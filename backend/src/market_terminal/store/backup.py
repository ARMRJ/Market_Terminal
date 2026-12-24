"""Backups of the database file, in `<data_dir>/backups`.

Two kinds: a copy before each schema change, and one copy a day. They hold imported trades
too, so the folder must stay inside the gitignored data directory. A backup is written under
a temporary name and renamed when complete, so a partial copy never looks like a backup.
"""

from __future__ import annotations

import logging
import shutil
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol

log = logging.getLogger(__name__)

KEEP_DAILY = 7
KEEP_MIGRATION = 3
SUFFIX = ".duckdb"


class BackupSource(Protocol):
    def backup_to(self, target: Path) -> None: ...


def _wal(path: Path) -> Path:
    return path.with_name(path.name + ".wal")


def prune(folder: Path, prefix: str, keep: int) -> None:
    """Delete all but the newest `keep` backups of one kind (names sort by time)."""
    files = sorted(folder.glob(f"{prefix}-*{SUFFIX}"))
    for old in files[: max(0, len(files) - keep)]:
        _wal(old).unlink(missing_ok=True)
        old.unlink()


def backup_before_migration(db: Path, folder: Path, now: datetime | None = None) -> Path:
    """Copy a database that nobody has open. Raises if it can't: the caller must not migrate."""
    stamp = (now or datetime.now(UTC)).strftime("%Y%m%dT%H%M%S%f")
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"migration-{stamp}{SUFFIX}"
    partial = target.with_name(target.name + ".partial")
    try:
        if _wal(db).exists():  # changes not yet merged into the main file
            shutil.copy2(_wal(db), _wal(target))
        shutil.copy2(db, partial)
        partial.rename(target)
    except OSError:
        partial.unlink(missing_ok=True)
        _wal(target).unlink(missing_ok=True)
        raise
    prune(folder, "migration", KEEP_MIGRATION)
    return target


class DailyBackup:
    """Makes one backup per local calendar day while the app runs."""

    def __init__(
        self,
        source: BackupSource,
        folder: Path,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._source = source
        self._folder = folder
        self._now = clock
        #: Why the last attempt failed; None if it worked (or none was needed).
        self.error: str | None = None

    def run_if_due(self) -> None:
        """Never raises: a failure is logged and kept in `error` for the DB screen."""
        target = self._folder / f"daily-{self._now().astimezone():%Y-%m-%d}{SUFFIX}"
        if target.exists():
            return
        partial = target.with_name(target.name + ".partial")
        try:
            self._folder.mkdir(parents=True, exist_ok=True)
            partial.unlink(missing_ok=True)  # left by a crash
            _wal(partial).unlink(missing_ok=True)
            self._source.backup_to(partial)
            partial.rename(target)
            prune(self._folder, "daily", KEEP_DAILY)
            self.error = None
        except Exception as exc:
            log.exception("daily backup failed")
            self.error = f"{type(exc).__name__}: {exc}"

    def last_at(self) -> datetime | None:
        """When the newest backup of either kind was made (UTC)."""
        times = [f.stat().st_mtime for f in self._folder.glob(f"*{SUFFIX}")]
        return datetime.fromtimestamp(max(times), UTC) if times else None
