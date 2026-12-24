"""One id is one series from one source, and one source series has one id."""

from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path

import duckdb
import pytest

from market_terminal.adapters.yahoo import YahooFinance
from market_terminal.domain.models import FetchedSeries, Observation, SeriesDef, parse_frequency
from market_terminal.ingest import IngestService
from market_terminal.store import AmbiguousSymbolError, DuplicateSeriesError, SeriesStore
from tests.conftest import FakeProvider
from tests.test_backup import old_database
from tests.test_yahoo_adapter import AAPL_META, FakeYahoo

NOW = datetime(2026, 11, 18, 22, 0, tzinfo=UTC)
AAPL = SeriesDef("EQ:AAPL", "yfinance", "AAPL", "Apple", kind="bars")
USDCAD = SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD", unit="CAD per USD")


@pytest.fixture
def store() -> SeriesStore:
    return SeriesStore(":memory:")


def test_ids_ignore_case(store: SeriesStore) -> None:
    assert store.add_series(replace(AAPL, series_id="eq:aapl")).series_id == "EQ:AAPL"
    with pytest.raises(DuplicateSeriesError):
        store.add_series(replace(AAPL, provider_code="OTHER"))


def test_adding_an_existing_id_never_overwrites(store: SeriesStore) -> None:
    store.add_series(AAPL)
    with pytest.raises(DuplicateSeriesError, match="already registered as EQ:AAPL"):
        store.add_series(replace(AAPL, provider="other", title="Something else"))
    assert store.list_series() == [AAPL]


def test_one_source_series_has_one_id(store: SeriesStore) -> None:
    store.add_series(AAPL)
    with pytest.raises(DuplicateSeriesError):
        store.add_series(replace(AAPL, series_id="EQ:APPLE"))


def test_database_itself_enforces_both_rules(store: SeriesStore) -> None:
    store.add_series(AAPL)
    insert = "INSERT INTO series_registry (series_id, provider, provider_code, title) VALUES "
    for values in ("('eq:aapl', 'x', 'y', '')", "('EQ:B', 'yfinance', 'AAPL', '')"):
        with pytest.raises(duckdb.ConstraintException):
            store._conn.execute(insert + values)


def test_same_measure_from_two_sources_is_two_series(store: SeriesStore) -> None:
    store.add_series(USDCAD)
    store.add_series(SeriesDef("FX:USDCAD=X", "yfinance", "USDCAD=X", "USD/CAD", kind="bars"))
    assert len(store.list_series()) == 2


def test_register_returns_the_existing_series_for_an_alias(store: SeriesStore) -> None:
    yahoo = FakeYahoo()
    service = IngestService(store, {"yfinance": YahooFinance(yahoo)})
    first = service.register("AAPL")
    # Yahoo answers with AAPL's own symbol for this alias.
    assert service.register("AAPL.ALIAS") == first
    assert len(store.list_series()) == 1


def test_register_refuses_an_id_owned_by_another_source(store: SeriesStore) -> None:
    store.add_series(replace(AAPL, provider="other", provider_code="US0378331005"))
    meta = {**AAPL_META, "symbol": "AAPL"}
    service = IngestService(store, {"yfinance": YahooFinance(FakeYahoo(meta=meta))})
    with pytest.raises(DuplicateSeriesError):
        service.register("AAPL.ALIAS")


def test_short_name_matching_two_series_lists_them(store: SeriesStore) -> None:
    store.add_series(SeriesDef("EQ:ABC", "yfinance", "ABC", "ABC Corp"))
    store.add_series(SeriesDef("ETF:ABC", "other", "ABC", "ABC fund"))
    with pytest.raises(AmbiguousSymbolError) as caught:
        store.resolve("abc")
    assert caught.value.ids == ["EQ:ABC", "ETF:ABC"]
    full = store.resolve("ETF:ABC")
    assert full is not None and full.title == "ABC fund"


def test_data_needs_a_registered_series(store: SeriesStore) -> None:
    data = FetchedSeries(observations=[Observation(date(2026, 11, 18), 1.0)])
    with pytest.raises(KeyError):
        store.save("FX:NOPE", data, "x", NOW)


def test_switching_source_replaces_the_data_only_once_fetched(store: SeriesStore) -> None:
    old = FakeProvider([Observation(date(2020, 1, 1), 1.0), Observation(date(2026, 11, 17), 2.0)])
    new = FakeProvider([Observation(date(2026, 11, 17), 9.0)])
    new.name, new.source_label = "ecb", "European Central Bank"
    service = IngestService(store, {"boc": old, "ecb": new}, clock=lambda: NOW)
    names = {"boc": "Bank of Canada", "ecb": "European Central Bank"}
    store.seed([USDCAD], names)
    service.ingest("FX:USDCAD")

    store.seed([replace(USDCAD, provider="ecb", provider_code="EXR/X")], names)
    new.error = ConnectionError("down")
    service.ingest("FX:USDCAD")
    assert len(store.observations("FX:USDCAD")) == 2  # old data kept

    new.error = None
    service.ingest("FX:USDCAD")
    assert new.calls[-1] == ("EXR/X", None)  # whole history
    assert store.observations("FX:USDCAD") == [Observation(date(2026, 11, 17), 9.0)]
    assert store.sources("FX:USDCAD") == ["European Central Bank"]
    assert store.revisions("FX:USDCAD") == []  # a new source isn't a revision


def test_catalog_clash_is_skipped(store: SeriesStore, caplog: pytest.LogCaptureFixture) -> None:
    store.add_series(replace(USDCAD, series_id="FX:MINE"))
    store.seed([USDCAD, SeriesDef("FX:EURCAD", "boc", "FXEURCAD", "EUR/CAD")], {"boc": "BoC"})
    assert [s.series_id for s in store.list_series()] == ["FX:EURCAD", "FX:MINE"]
    assert "already registered as FX:MINE" in caplog.text
    assert {s.source_name for s in store.list_series()} == {"BoC"}


def test_our_units_and_frequency_survive_a_fetch(
    store: SeriesStore, fake_provider: FakeProvider
) -> None:
    store.add_series(replace(USDCAD, unit="Ours", frequency="Daily"))
    IngestService(store, {"boc": fake_provider}).ingest("FX:USDCAD")
    series = store.get_series("FX:USDCAD")
    assert series is not None and (series.unit, series.frequency) == ("Ours", "Daily")
    assert series.source_name == "Bank of Canada"


def test_database_with_old_duplicates_opens_and_reports_them(tmp_path: Path) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    conn = duckdb.connect(str(path))
    conn.execute(
        "INSERT INTO series_registry (series_id, provider, provider_code, title) "
        "VALUES ('FX:COPY', 'boc', 'FXUSDCAD', 'copy')"
    )
    conn.close()
    store = SeriesStore(path)
    assert store.duplicates == ["same series under several ids: FX:COPY, FX:USDCAD"]
    assert len(store.list_series()) == 2
    with pytest.raises(DuplicateSeriesError):  # still checked for new series
        store.add_series(replace(USDCAD, series_id="FX:THIRD"))


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("Monthly", "Monthly"), ("business_daily", "Business daily"), ("Q", "Quarterly"), ("?", "")],
)
def test_parse_frequency(raw: str, expected: str) -> None:
    assert parse_frequency(raw) == expected
