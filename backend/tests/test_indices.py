"""Loading index members: list parsing, resuming, and behaviour when rate limited. Offline."""

from datetime import UTC, date, datetime

import httpx
import pytest
import respx

from market_terminal.adapters import yahoo
from market_terminal.adapters.index_members import INDICES, fetch_members, parse_sp500, parse_tsx
from market_terminal.domain.models import Bar, FetchedSeries, SeriesDef, SymbolInfo
from market_terminal.domain.ports import RateLimitedError
from market_terminal.ingest.indices import BACKOFF_S, MAX_FAILURES_IN_A_ROW, load, main
from market_terminal.ingest.service import IngestService
from market_terminal.store import SeriesStore

NOW = datetime(2026, 11, 16, 22, 0, tzinfo=UTC)

SP500 = """Symbol,Security,GICS Sector
MMM,3M,Industrials
BRK.B,Berkshire Hathaway,Financials
"""

TSX = """\ufeffFund Holdings as of,"Dec 24, 2026"
\u00a0
Ticker,Name,Asset Class,Market Value,Exchange
RY,ROYAL BANK OF CANADA,Equity,"2,679.87",Toronto Stock Exchange
CAR.UN,CANADIAN APARTMENT PROPERTIES REAL,Equity,"1.00",Toronto Stock Exchange
BBD.B,BOMBARDIER CLASS B,Equity,"1.00",Toronto Stock Exchange
2299955D,CONSTELLATION SOFTWARE INC,Equity,"0.61",Toronto Stock Exchange
CAD,CAD CASH,Cash,"77.00",-
PTH7,S&P/TSE 60 INDEX MAR 27,Futures,"0.00",The Montreal Exchange
\u00a0
"""


def test_lists_become_yahoo_tickers() -> None:
    assert parse_sp500(SP500) == ["BRK-B", "MMM"]
    assert parse_tsx(TSX) == ["BBD-B.TO", "CAR-UN.TO", "RY.TO"]


def test_changed_format_is_an_error() -> None:
    with pytest.raises(ValueError, match="format"):
        parse_tsx("<html>please accept our terms</html>")


@respx.mock
def test_implausibly_short_list_is_refused() -> None:
    respx.get(INDICES["sp500"].url).mock(return_value=httpx.Response(200, text=SP500))
    with pytest.raises(ValueError, match="got 2 members"):
        fetch_members(INDICES["sp500"])


def test_etf_list_needs_no_download(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["etfs", "--dry-run"]) == 0
    listed = capsys.readouterr().out.splitlines()[-1].split()
    assert len(listed) == len(set(listed)) == 25
    assert {"XLK", "XLC", "XFN.TO"} <= set(listed)


class FakeYahoo:
    name = "yfinance"
    source_label = "Yahoo Finance"

    def __init__(self) -> None:
        self.unknown: set[str] = set()
        self.lookup_refusals = 0
        self.fetch_refusals = 0
        self.fetched: list[str] = []

    def lookup(self, symbol: str) -> SymbolInfo | None:
        if self.lookup_refusals:
            self.lookup_refusals -= 1
            raise RateLimitedError(900)
        if symbol in self.unknown:
            return None
        return SymbolInfo(symbol, "EQ", symbol, "USD", "NYSE")

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        self.fetched.append(code)
        if self.fetch_refusals:
            self.fetch_refusals -= 1
            raise RateLimitedError(900)
        return FetchedSeries(bars=[Bar(date(2026, 11, 16), 1, 1, 1, 1, 1, 1)], frequency="Daily")


class Loader:
    def __init__(self) -> None:
        self.yahoo = FakeYahoo()
        self.store = SeriesStore(":memory:")
        self.service = IngestService(self.store, {"yfinance": self.yahoo}, clock=lambda: NOW)
        self.sleeps: list[float] = []

    def run(self, *symbols: str):
        return load(self.store, self.service, symbols, self.sleeps.append, lambda _: None)


@pytest.fixture
def loader() -> Loader:
    return Loader()


def test_second_run_skips_what_is_loaded(loader: Loader) -> None:
    assert loader.run("A", "B").loaded == ["A", "B"]
    again = loader.run("A", "B", "C")
    assert (again.loaded, again.skipped) == (["C"], ["A", "B"])
    assert loader.yahoo.fetched == ["A", "B", "C"]


def test_unknown_ticker_is_reported_and_the_rest_loads(loader: Loader) -> None:
    loader.yahoo.unknown = {"A"}
    result = loader.run("A", "B")
    assert list(result.failed) == ["A"] and result.loaded == ["B"]


@pytest.mark.parametrize("where", ["lookup_refusals", "fetch_refusals"])
def test_rate_limit_waits_then_retries_the_same_stock(loader: Loader, where: str) -> None:
    setattr(loader.yahoo, where, 2)
    assert loader.run("A", "B").loaded == ["A", "B"]
    assert loader.sleeps[:2] == list(BACKOFF_S[:2])


def test_persistent_rate_limit_stops_the_run(loader: Loader) -> None:
    loader.yahoo.lookup_refusals = 1000
    result = loader.run("A", "B")
    assert result.stopped and not result.loaded
    assert loader.sleeps == list(BACKOFF_S)


def test_many_failures_in_a_row_stop_the_run(loader: Loader) -> None:
    symbols = [f"X{i}" for i in range(50)]
    loader.yahoo.unknown = set(symbols)
    result = loader.run(*symbols)
    assert result.stopped and len(result.failed) == MAX_FAILURES_IN_A_ROW


def test_updates_leave_a_refusing_provider_alone(loader: Loader) -> None:
    for code in "ABC":
        loader.store.add_series(SeriesDef(f"EQ:{code}", "yfinance", code, code, kind="bars"))
    loader.yahoo.fetch_refusals = 1
    loader.service.ingest_due()
    assert loader.yahoo.fetched == ["A"]  # refused, so B and C aren't tried
    loader.service.ingest_due()
    assert loader.yahoo.fetched == ["A"]


def test_yahoo_calls_are_spaced_and_refusals_translated(monkeypatch: pytest.MonkeyPatch) -> None:
    from yfinance.exceptions import YFRateLimitError

    sleeps: list[float] = []
    monkeypatch.setattr(yahoo.time, "sleep", sleeps.append)
    monkeypatch.setattr(yahoo.time, "monotonic", lambda: 100.0)
    client = yahoo._YFinanceClient()
    with client._call():
        pass
    with pytest.raises(RateLimitedError), client._call():
        raise YFRateLimitError()
    assert sleeps == [0, yahoo.MIN_INTERVAL_S]
