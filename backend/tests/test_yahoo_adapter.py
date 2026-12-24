"""Yahoo adapter against frames shaped like yfinance 1.x output (auto_adjust=False):
DatetimeIndex in the exchange time zone; Open, High, Low, Close, Adj Close, Volume."""

from datetime import date
from typing import Any

import pandas as pd
import pytest

from market_terminal.adapters.yahoo import (
    YahooFinance,
    parse_actions,
    parse_history,
    parse_metadata,
)
from market_terminal.domain.models import CorporateAction
from market_terminal.domain.ports import UnsupportedSymbolError


def frame(rows: list[tuple[str, float, float, float, float, float, float]]) -> pd.DataFrame:
    index = pd.DatetimeIndex([r[0] for r in rows]).tz_localize("America/New_York")
    return pd.DataFrame(
        [r[1:] for r in rows],
        index=index,
        columns=["Open", "High", "Low", "Close", "Adj Close", "Volume"],
    )


AAPL = frame(
    [
        ("2026-11-17", 228.0, 231.5, 227.1, 230.4, 229.9, 51_000_000),
        ("2026-11-16", 226.5, 228.9, 225.0, 228.1, 227.6, 48_000_000),
        ("2026-11-18", 230.5, 233.0, 229.8, 232.7, 232.2, 55_000_000),
    ]
)
AAPL["Dividends"] = [0.0, 0.0, 0.5]  # ex-date Nov 18
AAPL["Stock Splits"] = 0.0

AAPL_META: dict[str, Any] = {
    "symbol": "AAPL",
    "instrumentType": "EQUITY",
    "currency": "USD",
    "longName": "Apple Inc.",
    "fullExchangeName": "NasdaqGS",
}


class FakeYahoo:
    def __init__(self, history: pd.DataFrame | None = None, meta: dict[str, Any] | None = None):
        self.history_frame = history if history is not None else AAPL
        self.meta = meta if meta is not None else AAPL_META
        self.about: dict[str, Any] = {
            "longBusinessSummary": "Makes phones.",
            "sector": "Technology",
            "industry": "Consumer Electronics",
        }
        self.calls: list[tuple[str, date | None]] = []

    def history(self, symbol: str, start: date | None) -> pd.DataFrame:
        self.calls.append((symbol, start))
        return self.history_frame

    def metadata(self, symbol: str) -> dict[str, Any]:
        return self.meta

    def info(self, symbol: str) -> dict[str, Any]:
        return self.about


def test_parses_bars_by_exchange_date_sorted() -> None:
    bars = parse_history(AAPL)
    assert [b.date for b in bars] == [date(2026, 11, 16), date(2026, 11, 17), date(2026, 11, 18)]
    last = bars[-1]
    assert (last.open, last.high, last.low, last.close) == (230.5, 233.0, 229.8, 232.7)
    assert last.adj_close == 232.2 and last.volume == 55_000_000


def test_skips_empty_rows_and_tolerates_missing_adj_close() -> None:
    nan = float("nan")
    df = frame(
        [("2026-11-16", 1, 2, 0.5, 1.5, 1.4, 10), ("2026-11-17", nan, nan, nan, nan, nan, nan)]
    )
    df = df.drop(columns=["Adj Close"])
    [bar] = parse_history(df)
    assert bar.adj_close == bar.close == 1.5


def test_parses_dividends_gains_and_splits() -> None:
    df = AAPL.copy()
    df["Stock Splits"] = [4.0, 0.0, 0.0]
    df["Capital Gains"] = [0.0, float("nan"), 1.25]
    assert parse_actions(df) == [
        CorporateAction(date(2026, 11, 17), "split", 4.0),
        CorporateAction(date(2026, 11, 18), "capital_gain", 1.25),
        CorporateAction(date(2026, 11, 18), "dividend", 0.5),
    ]
    assert parse_actions(pd.DataFrame()) == []


def test_empty_frame_gives_no_bars() -> None:
    assert parse_history(pd.DataFrame()) == []


@pytest.mark.parametrize(
    ("instrument", "expected_id"),
    [
        ("EQUITY", "EQ:AAPL"),
        ("ETF", "ETF:AAPL"),
        ("CRYPTOCURRENCY", "CRYPTO:AAPL"),
        ("INDEX", "INDEX:AAPL"),
    ],
)
def test_metadata_maps_asset_class(instrument: str, expected_id: str) -> None:
    info = parse_metadata("aapl", {**AAPL_META, "instrumentType": instrument})
    assert info is not None and info.series_id == expected_id


def test_unsupported_instrument_is_refused_not_called_a_stock() -> None:
    with pytest.raises(UnsupportedSymbolError, match="OPTION"):
        parse_metadata("AAPL270115C00250000", {**AAPL_META, "instrumentType": "OPTION"})


def test_metadata_fields() -> None:
    info = parse_metadata("aapl", AAPL_META)
    assert info is not None
    assert (info.symbol, info.title, info.currency, info.exchange) == (
        "AAPL",
        "Apple Inc.",
        "USD",
        "NasdaqGS",
    )


def test_unknown_symbol_has_no_metadata() -> None:
    assert parse_metadata("NOPE", {}) is None
    assert parse_metadata("NOPE", {"instrumentType": "EQUITY"}) is None  # no currency


def test_fetch_full_history_and_incremental() -> None:
    client = FakeYahoo()
    provider = YahooFinance(client)
    assert len(provider.fetch("AAPL").bars) == 3
    provider.fetch("AAPL", date(2026, 11, 11))
    assert client.calls == [("AAPL", None), ("AAPL", date(2026, 11, 11))]


def test_fetch_with_no_history_at_all_is_an_error() -> None:
    with pytest.raises(LookupError):
        YahooFinance(FakeYahoo(history=pd.DataFrame())).fetch("NOPE")


def test_incremental_fetch_with_nothing_new_is_fine() -> None:
    assert (
        YahooFinance(FakeYahoo(history=pd.DataFrame())).fetch("AAPL", date(2026, 11, 18)).bars == []
    )
