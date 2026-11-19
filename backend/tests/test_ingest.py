from datetime import UTC, date, datetime, timedelta

import pytest

from market_terminal.domain.models import Observation, SeriesDef
from market_terminal.ingest import IngestService
from market_terminal.store import SeriesStore
from tests.conftest import FakeProvider

NOW = datetime(2026, 11, 19, 12, 0, tzinfo=UTC)


def setup(provider: FakeProvider) -> tuple[SeriesStore, IngestService]:
    store = SeriesStore(":memory:")
    store.upsert_series(SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD"))
    return store, IngestService(store, {"boc": provider}, clock=lambda: NOW)


def test_first_ingest_fetches_full_history(fake_provider: FakeProvider) -> None:
    store, service = setup(fake_provider)
    run = service.ingest("FX:USDCAD")
    assert run.status == "ok" and run.rows == 3
    assert fake_provider.calls == [("FXUSDCAD", None)]
    assert store.sources("FX:USDCAD") == ["Bank of Canada"]


def test_reingest_refetches_revision_window_without_duplicates(fake_provider: FakeProvider) -> None:
    store, service = setup(fake_provider)
    service.ingest("FX:USDCAD")
    # The provider revises a value and publishes a new day.
    fake_provider.observations[-1] = Observation(date(2026, 11, 18), 1.4330)
    fake_provider.observations.append(Observation(date(2026, 11, 19), 1.4350))
    service.ingest("FX:USDCAD")

    assert fake_provider.calls[-1] == ("FXUSDCAD", date(2026, 11, 11))  # last date - 7 days
    values = {o.date.day: o.value for o in store.observations("FX:USDCAD")}
    assert values == {16: 1.4298, 17: 1.4291, 18: 1.4330, 19: 1.4350}


def test_provider_metadata_updates_registry(fake_provider: FakeProvider) -> None:
    store, service = setup(fake_provider)
    service.ingest("FX:USDCAD")
    series = store.get_series("FX:USDCAD")
    assert series is not None
    assert series.unit == "Canadian dollars per US dollar"
    assert series.title == "USD/CAD"  # our catalog title is kept


def test_provider_failure_is_recorded_not_raised(fake_provider: FakeProvider) -> None:
    store, service = setup(fake_provider)
    fake_provider.error = ConnectionError("network down")
    run = service.ingest("FX:USDCAD")
    assert run.status == "error" and run.error and "network down" in run.error
    assert store.observations("FX:USDCAD") == []
    last = store.last_run("FX:USDCAD")
    assert last is not None and last.status == "error"


def test_unknown_series_raises(fake_provider: FakeProvider) -> None:
    _, service = setup(fake_provider)
    with pytest.raises(KeyError):
        service.ingest("FX:NOPE")


def test_ingest_stale_skips_fresh_series(fake_provider: FakeProvider) -> None:
    _, service = setup(fake_provider)
    service.ingest("FX:USDCAD")
    assert service.ingest_stale(timedelta(hours=12)) == []
    assert len(service.ingest_stale(timedelta(0))) == 1
