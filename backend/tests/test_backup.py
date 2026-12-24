from datetime import UTC, datetime, timedelta
from pathlib import Path

import duckdb
import pytest

from market_terminal.domain.models import SeriesDef
from market_terminal.store import SeriesStore, backup, series_store
from market_terminal.store.backup import DailyBackup

NOW = datetime(2026, 11, 18, 15, 0, tzinfo=UTC)
USDCAD = SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD")


def old_database(path: Path) -> None:
    """A version 5 database with one series, as written before these features existed."""
    conn = duckdb.connect(str(path))
    conn.execute("CREATE TABLE schema_version (version INTEGER)")
    for version, sql in series_store._migrations():
        if version <= 5:
            conn.execute(sql)
            conn.execute("INSERT INTO schema_version VALUES (?)", [version])
    conn.execute(
        "INSERT INTO series_registry (series_id, provider, provider_code, title) "
        "VALUES ('FX:USDCAD', 'boc', 'FXUSDCAD', 'USD/CAD')"
    )
    conn.close()


def add_migration(monkeypatch: pytest.MonkeyPatch) -> None:
    real = series_store._migrations()
    extra = [*real, (999, "CREATE TABLE newer (x INTEGER)")]
    monkeypatch.setattr(series_store, "_migrations", lambda: extra)


def test_migration_is_preceded_by_a_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    add_migration(monkeypatch)
    SeriesStore(path).close()
    [copy] = (tmp_path / "backups").glob("migration-*.duckdb")
    conn = duckdb.connect(str(copy))
    assert conn.execute("SELECT max(version) FROM schema_version").fetchone() == (5,)
    assert conn.execute("SELECT series_id FROM series_registry").fetchall() == [("FX:USDCAD",)]
    SeriesStore(path).close()  # up to date now: no second copy
    assert len(list((tmp_path / "backups").glob("*.duckdb"))) == 1


def test_new_database_needs_no_backup(tmp_path: Path) -> None:
    SeriesStore(tmp_path / "market.duckdb").close()
    assert not (tmp_path / "backups").exists()


def test_failed_copy_stops_the_migration(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    add_migration(monkeypatch)

    def full_disk(*_: object) -> None:
        raise OSError("No space left on device")

    monkeypatch.setattr(backup.shutil, "copy2", full_disk)
    with pytest.raises(OSError, match="No space"):
        SeriesStore(path)
    conn = duckdb.connect(str(path))
    assert conn.execute("SELECT max(version) FROM schema_version").fetchone() == (5,)
    assert list((tmp_path / "backups").iterdir()) == []


def test_daily_backup_once_a_day_and_pruned(tmp_path: Path) -> None:
    store = SeriesStore(tmp_path / "market.duckdb")
    store.upsert_series(USDCAD)
    clock = [NOW]
    folder = tmp_path / "back'ups"  # quoting
    daily = DailyBackup(store, folder, lambda: clock[0])
    daily.run_if_due()
    daily.run_if_due()
    assert daily.error is None and daily.last_at() is not None
    [copy] = folder.iterdir()
    copied = SeriesStore(copy)
    assert [s.series_id for s in copied.list_series()] == ["FX:USDCAD"]
    copied.close()

    for _ in range(9):
        clock[0] += timedelta(days=1)
        daily.run_if_due()
    assert len(list(folder.iterdir())) == backup.KEEP_DAILY
    assert store.list_series()  # the live store still works


def test_daily_backup_failure_is_reported_not_raised(tmp_path: Path) -> None:
    class Broken:
        def backup_to(self, target: Path) -> None:
            raise RuntimeError("disk full")

    daily = DailyBackup(Broken(), tmp_path, lambda: NOW)
    daily.run_if_due()
    assert daily.error and "disk full" in daily.error
    assert daily.last_at() is None
