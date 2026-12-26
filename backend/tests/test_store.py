import json
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import duckdb

from market_terminal.domain.models import (
    Bar,
    FetchedSeries,
    IngestRun,
    Observation,
    Revision,
    SeriesDef,
)
from market_terminal.store import SeriesStore, series_store
from tests.test_backup import old_database

USDCAD = SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD")
NOW = datetime(2026, 11, 18, 22, 0, tzinfo=UTC)


def store_with_usdcad() -> SeriesStore:
    store = SeriesStore(":memory:")
    store.add_series(USDCAD)
    return store


def save(store: SeriesStore, *obs: Observation, at: datetime = NOW) -> None:
    store.save("FX:USDCAD", FetchedSeries(observations=list(obs)), "BoC", at)


def test_migrations_are_idempotent(tmp_path: Path) -> None:
    path = tmp_path / "db" / "market.duckdb"
    SeriesStore(path).close()
    store = SeriesStore(path)  # reopening must not re-run 001
    store.add_series(USDCAD)
    assert store.list_series() == [USDCAD]


def test_upsert_replaces_by_date_without_duplicates() -> None:
    store = store_with_usdcad()
    save(store, Observation(date(2026, 11, 17), 1.40))
    save(store, Observation(date(2026, 11, 17), 1.4291), Observation(date(2026, 11, 18), 1.4326))
    assert store.observations("FX:USDCAD") == [
        Observation(date(2026, 11, 17), 1.4291),
        Observation(date(2026, 11, 18), 1.4326),
    ]
    assert store.last_date("FX:USDCAD") == date(2026, 11, 18)
    assert store.sources("FX:USDCAD") == ["BoC"]


def test_observations_filter_by_range() -> None:
    store = store_with_usdcad()
    obs = [Observation(date(2026, 11, d), 1.0 + d / 100) for d in (16, 17, 18)]
    save(store, *obs)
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


def test_changed_value_is_kept_as_a_revision_once() -> None:
    store = store_with_usdcad()
    day, later = date(2026, 11, 17), NOW + timedelta(days=1)
    save(store, Observation(day, 1.40), Observation(date(2026, 11, 18), 1.43))
    save(store, Observation(day, 1.41), Observation(date(2026, 11, 18), 1.43), at=later)
    save(store, Observation(day, 1.41), at=later + timedelta(days=1))  # unchanged
    assert store.revisions("FX:USDCAD") == [Revision(day, 1.40, NOW, later)]


def test_version_5_database_keeps_its_data(tmp_path: Path) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    conn = duckdb.connect(str(path))
    conn.execute(
        "INSERT INTO observations VALUES ('FX:USDCAD', '2026-11-18', 1.4326, 'BoC', '2026-11-18')"
    )
    conn.close()
    store = SeriesStore(path)
    assert store.list_series() == [USDCAD]
    assert store.observations("FX:USDCAD") == [Observation(date(2026, 11, 18), 1.4326)]
    assert store.duplicates == []


def test_full_history_write_is_fast_enough_to_hold_the_lock() -> None:
    store = store_with_usdcad()
    days = [date(1980, 1, 1) + timedelta(days=i) for i in range(12_000)]
    started = time.perf_counter()
    store.save(
        "FX:USDCAD", FetchedSeries(bars=[Bar(d, 1, 2, 0.5, 1.5, 1.4, None) for d in days]), "x", NOW
    )
    assert time.perf_counter() - started < 5  # row-by-row inserts took over 40 s


def test_period_stats_for_values() -> None:
    store = store_with_usdcad()
    save(
        store,
        Observation(date(2025, 11, 17), 1.30),  # on or before a year ago
        Observation(date(2025, 12, 31), 1.40),  # last of the previous year
        Observation(date(2026, 3, 2), 1.50),  # 52-week high
        Observation(date(2026, 10, 16), 1.35),  # on or before a month ago (Oct 18)
        Observation(date(2026, 11, 18), 1.38),
    )
    stats = store.period_stats("FX:USDCAD")
    assert (stats.open, stats.high, stats.low) == (None, None, None)
    assert (stats.high_52w, stats.low_52w) == (1.50, 1.35)
    assert (stats.month_ago, stats.year_end, stats.year_ago) == (1.35, 1.40, 1.30)


def test_period_stats_without_data() -> None:
    assert store_with_usdcad().period_stats("FX:USDCAD").high_52w is None


def test_saved_watchlists_become_worksheets(tmp_path: Path) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    conn = duckdb.connect(str(path))
    conn.execute(
        "INSERT INTO watchlists VALUES ('tech', '[\"AAPL\",\"MSFT\"]', '2026-12-20'), "
        "('Banks', '[\"RY.TO\"]', '2026-12-21')"
    )
    conn.close()
    store = SeriesStore(path)
    sheets = store.worksheets()
    assert [(w.name, w.position, w.version) for w in sheets] == [("Banks", 0, 0), ("tech", 1, 0)]
    assert json.loads(sheets[1].data) == {"symbols": ["AAPL", "MSFT"]}
    assert sheets[1].symbols == ["AAPL", "MSFT"]
    store.close()


def test_migration_numbers_are_unique() -> None:
    """Two files with one number: a database already past it would skip the newer one."""
    versions = [version for version, _ in series_store._migrations()]
    assert len(versions) == len(set(versions))
