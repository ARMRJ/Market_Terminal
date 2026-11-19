from datetime import UTC, date, datetime
from pathlib import Path

from market_terminal.domain.models import IngestRun, Observation, SeriesDef
from market_terminal.store import SeriesStore

USDCAD = SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD")
NOW = datetime(2026, 11, 18, 22, 0, tzinfo=UTC)


def store_with_usdcad() -> SeriesStore:
    store = SeriesStore(":memory:")
    store.upsert_series(USDCAD)
    return store


def test_migrations_are_idempotent(tmp_path: Path) -> None:
    path = tmp_path / "db" / "market.duckdb"
    SeriesStore(path).close()
    store = SeriesStore(path)  # reopening must not re-run 001
    store.upsert_series(USDCAD)
    assert store.list_series() == [USDCAD]


def test_upsert_replaces_by_date_without_duplicates() -> None:
    store = store_with_usdcad()
    store.upsert_observations("FX:USDCAD", [Observation(date(2026, 11, 17), 1.40)], "BoC", NOW)
    store.upsert_observations(
        "FX:USDCAD",
        [Observation(date(2026, 11, 17), 1.4291), Observation(date(2026, 11, 18), 1.4326)],
        "BoC",
        NOW,
    )
    assert store.observations("FX:USDCAD") == [
        Observation(date(2026, 11, 17), 1.4291),
        Observation(date(2026, 11, 18), 1.4326),
    ]
    assert store.last_date("FX:USDCAD") == date(2026, 11, 18)
    assert store.sources("FX:USDCAD") == ["BoC"]


def test_observations_filter_by_range() -> None:
    store = store_with_usdcad()
    obs = [Observation(date(2026, 11, d), 1.0 + d / 100) for d in (16, 17, 18)]
    store.upsert_observations("FX:USDCAD", obs, "BoC", NOW)
    assert [o.date.day for o in store.observations("FX:USDCAD", start=date(2026, 11, 17))] == [
        17,
        18,
    ]
    assert [o.date.day for o in store.observations("FX:USDCAD", end=date(2026, 11, 16))] == [16]


def test_resolve_accepts_id_code_and_provider_code() -> None:
    store = store_with_usdcad()
    for query in ("FX:USDCAD", "fx:usdcad", "USDCAD", "FXUSDCAD"):
        resolved = store.resolve(query)
        assert resolved is not None and resolved.series_id == "FX:USDCAD", query
    assert store.resolve("EURCAD") is None


def test_last_run_is_utc_and_filters_by_status() -> None:
    store = store_with_usdcad()
    store.record_run(IngestRun("FX:USDCAD", NOW, NOW, "ok", 3))
    later = datetime(2026, 11, 19, 22, 0, tzinfo=UTC)
    store.record_run(IngestRun("FX:USDCAD", later, later, "error", 0, "boom"))
    last = store.last_run("FX:USDCAD")
    ok = store.last_run("FX:USDCAD", status="ok")
    assert last is not None and last.status == "error" and last.finished_at == later
    assert ok is not None and ok.finished_at == NOW and ok.finished_at.tzinfo == UTC
