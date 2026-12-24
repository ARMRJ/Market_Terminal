"""Each asset class and the attributes it offers."""

from datetime import UTC, date, datetime
from pathlib import Path

import duckdb
import pytest

from market_terminal.adapters.yahoo import YahooFinance
from market_terminal.domain.instruments import (
    CLASSES,
    Crypto,
    EconomicSeries,
    Etf,
    FxRate,
    InterestRate,
    Series,
    Stock,
    check_details,
    class_for,
)
from market_terminal.domain.models import (
    Bar,
    CorporateAction,
    FetchedSeries,
    Observation,
    SeriesDef,
)
from market_terminal.ingest import IngestService
from market_terminal.services import SeriesLibrary, UnknownSeriesError
from market_terminal.store import SeriesStore
from tests.test_backup import old_database
from tests.test_yahoo_adapter import FakeYahoo

NOW = datetime(2026, 11, 18, 22, 0, tzinfo=UTC)
D1, D2 = date(2026, 11, 17), date(2026, 11, 18)
BARS = [Bar(D1, 10, 12, 9, 11, 11, 500), Bar(D2, 11, 13, 10, 12, 12, None)]


@pytest.fixture
def store() -> SeriesStore:
    return SeriesStore(":memory:")


def add(store: SeriesStore, definition: SeriesDef, data: FetchedSeries) -> Series:
    store.add_series(definition)
    store.save(definition.series_id, data, "test", NOW)
    return SeriesLibrary(store).get(definition.series_id)


def test_stock_offers_every_attribute(store: SeriesStore) -> None:
    service = IngestService(store, {"yfinance": YahooFinance(FakeYahoo())}, clock=lambda: NOW)
    service.register("AAPL")
    aapl = SeriesLibrary(store).get("aapl")
    assert isinstance(aapl, Stock)
    assert (aapl.id, aapl.ticker, aapl.name) == ("EQ:AAPL", "AAPL", "Apple Inc.")
    assert (aapl.source, aapl.currency, aapl.exchange) == ("Yahoo Finance", "USD", "NasdaqGS")
    assert (aapl.sector, aapl.industry) == ("Technology", "Consumer Electronics")
    assert aapl.description == "Makes phones."
    assert (aapl.frequency, aapl.unit) == ("Daily", "USD")
    assert (aapl.first_date, aapl.last_date) == (date(2026, 11, 16), D2)
    assert aapl.as_of == NOW
    assert [o.value for o in aapl.open] == [226.5, 228.0, 230.5]
    assert [o.value for o in aapl.high] == [228.9, 231.5, 233.0]
    assert [o.value for o in aapl.low] == [225.0, 227.1, 229.8]
    assert [o.value for o in aapl.close] == [228.1, 230.4, 232.7]
    assert aapl.adj_close[0].value == pytest.approx(228.1 * (1 - 0.5 / 230.4))
    assert aapl.volume[-1] == Observation(D2, 55_000_000)
    assert aapl.dividends == [Observation(D2, 0.5)] and aapl.splits == []
    assert aapl.latest is not None and aapl.latest.close == 232.7


def test_between_limits_prices_and_dividends(store: SeriesStore) -> None:
    data = FetchedSeries(bars=BARS, actions=[CorporateAction(D2, "dividend", 1)])
    stock = add(store, SeriesDef("EQ:X", "p", "X", "X", kind="bars"), data)
    assert isinstance(stock, Stock)
    first = stock.between(end=D1)
    assert [o.date for o in first.close] == [D1] and first.dividends == []
    assert first.adj_close[0].value == pytest.approx(10)  # the later dividend still counts
    assert first.last_date == D2


def test_etf_has_capital_gains(store: SeriesStore) -> None:
    data = FetchedSeries(bars=BARS, actions=[CorporateAction(D2, "capital_gain", 2)])
    etf = add(store, SeriesDef("ETF:X", "p", "X", "X", kind="bars"), data)
    assert isinstance(etf, Etf) and etf.capital_gains == [Observation(D2, 2)]


def test_crypto_pair(store: SeriesStore) -> None:
    coin = add(
        store,
        SeriesDef("CRYPTO:BTC-USD", "p", "BTC-USD", "Bitcoin", kind="bars"),
        FetchedSeries(bars=BARS),
    )
    assert isinstance(coin, Crypto)
    assert (coin.base_currency, coin.quote_currency) == ("BTC", "USD")
    assert coin.adj_close == coin.close


def test_fx_from_a_daily_fixing_and_from_bars(store: SeriesStore) -> None:
    fixing = add(
        store,
        SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD"),
        FetchedSeries(observations=[Observation(D2, 1.4)]),
    )
    assert isinstance(fixing, FxRate)
    assert (fixing.base_currency, fixing.quote_currency) == ("USD", "CAD")
    assert fixing.rate == [Observation(D2, 1.4)] and fixing.latest == Observation(D2, 1.4)
    assert fixing.open is None and fixing.high is None and fixing.low is None

    quoted = add(
        store,
        SeriesDef("FX:CAD=X", "yfinance", "CAD=X", "USD/CAD", kind="bars"),
        FetchedSeries(bars=BARS),
    )
    assert isinstance(quoted, FxRate)
    assert (quoted.base_currency, quoted.quote_currency) == ("USD", "CAD")
    assert [o.value for o in quoted.rate] == [11, 12]
    assert quoted.high is not None and quoted.high[-1].value == 13


def test_rate_and_economic_series(store: SeriesStore) -> None:
    rate = add(
        store,
        SeriesDef("RATE:X", "p", "R", "R", attributes={"country": "Canada", "tenor": "10Y"}),
        FetchedSeries(observations=[Observation(D1, 3.0), Observation(D2, 3.1)]),
    )
    assert isinstance(rate, InterestRate)
    assert (rate.country, rate.tenor, len(rate.values)) == ("Canada", "10Y", 2)

    cpi = add(
        store,
        SeriesDef("MACRO:X", "p", "M", "M", attributes={"seasonal_adjustment": "Not adjusted"}),
        FetchedSeries(observations=[Observation(D1, 100)]),
    )
    store.save("MACRO:X", FetchedSeries(observations=[Observation(D1, 101)]), "test", NOW)
    assert isinstance(cpi, EconomicSeries)
    assert cpi.seasonal_adjustment == "Not adjusted" and cpi.country is None
    assert [r.old_value for r in cpi.revisions] == [100]
    assert cpi.latest == Observation(D1, 101)


def test_attributes_of_other_types_are_errors() -> None:
    assert not hasattr(EconomicSeries, "dividends")
    assert not hasattr(Crypto, "dividends")
    assert not hasattr(Stock, "capital_gains")
    assert not hasattr(FxRate, "volume")


def test_prefix_decides_the_class() -> None:
    assert {p: class_for(f"{p}:X").asset_class for p in CLASSES} == {p: p for p in CLASSES}
    with pytest.raises(ValueError, match="unknown asset class"):
        class_for("OPTION:X")


def test_unknown_details_are_refused() -> None:
    with pytest.raises(ValueError, match="tenor"):
        check_details(SeriesDef("EQ:X", "p", "X", "X", attributes={"tenor": "10Y"}))


def test_unknown_name(store: SeriesStore) -> None:
    with pytest.raises(UnknownSeriesError):
        SeriesLibrary(store).get("NOPE")


def test_failed_description_does_not_block_registration(store: SeriesStore) -> None:
    yahoo = FakeYahoo()

    def boom(symbol: str) -> dict[str, object]:
        raise ConnectionError("no summary today")

    yahoo.info = boom  # type: ignore[method-assign]
    IngestService(store, {"yfinance": YahooFinance(yahoo)}).register("AAPL")
    aapl = SeriesLibrary(store).get("AAPL")
    assert isinstance(aapl, Stock)
    assert aapl.description == "" and aapl.sector is None and len(aapl.close) == 3


def test_old_descriptions_become_the_exchange(tmp_path: Path) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    conn = duckdb.connect(str(path))
    conn.execute(
        "INSERT INTO series_registry (series_id, provider, provider_code, title, description, "
        "kind) VALUES ('EQ:X', 'yfinance', 'X', 'X', 'Bob''s \"Exchange\"', 'bars')"
    )
    conn.close()
    stock = SeriesLibrary(SeriesStore(path)).get("X")
    assert isinstance(stock, Stock)
    assert stock.exchange == 'Bob\'s "Exchange"' and stock.description == ""
