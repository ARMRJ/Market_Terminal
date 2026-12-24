"""DuckDB-backed store for series, observations and ingest runs.

The rest of the app only talks to this class, so moving to Postgres/TimescaleDB later is
contained here. All timestamps are UTC; DuckDB stores them without a zone.
"""

from __future__ import annotations

import threading
from collections.abc import Iterable
from datetime import UTC, date, datetime
from importlib import resources
from pathlib import Path

import duckdb

from market_terminal.domain.models import Bar, IngestRun, Observation, SeriesDef
from market_terminal.store.backup import backup_before_migration
from market_terminal.store.news_store import NewsQueries
from market_terminal.store.portfolio_store import PortfolioQueries
from market_terminal.store.workspace_store import WorkspaceQueries

MIGRATIONS_PACKAGE = "market_terminal.store.migrations"


class StoreLockedError(RuntimeError):
    """Another process (usually the running app) has the database open for writing."""


def _migrations() -> list[tuple[int, str]]:
    files = [f for f in resources.files(MIGRATIONS_PACKAGE).iterdir() if f.name.endswith(".sql")]
    return sorted((int(f.name.split("_", 1)[0]), f.read_text()) for f in files)


def _to_db(ts: datetime) -> datetime:
    return ts.astimezone(UTC).replace(tzinfo=None)


def _from_db(ts: datetime) -> datetime:
    return ts.replace(tzinfo=UTC)


class SeriesStore(NewsQueries, WorkspaceQueries, PortfolioQueries):
    def __init__(self, path: Path | str) -> None:
        """Open (and migrate) the store. `":memory:"` gives a throwaway store for tests."""
        if isinstance(path, Path):
            path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = self._connect(path)
        # One connection shared by the API and the scheduler thread: serialise access.
        self._lock = threading.Lock()
        if isinstance(path, Path) and self._has_pending_migration():
            # Copy the file while nobody has it open. If that fails, don't migrate.
            self._conn.close()
            backup_before_migration(path, path.parent / "backups")
            self._conn = self._connect(path)
        self._migrate()

    @staticmethod
    def _connect(path: Path | str) -> duckdb.DuckDBPyConnection:
        try:
            return duckdb.connect(str(path))
        except duckdb.IOException as exc:
            if "lock" in str(exc).lower():
                raise StoreLockedError(
                    f"{path} is in use by another process. Close the app (or `make dev`) "
                    "first, or refresh from inside the app."
                ) from exc
            raise

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # -- schema -------------------------------------------------------------------------

    def _version(self) -> int:
        """Schema version of the open database; 0 for a new one."""
        self._conn.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER)")
        row = self._conn.execute("SELECT max(version) FROM schema_version").fetchone()
        return (row[0] if row else None) or 0

    def _has_pending_migration(self) -> bool:
        current = self._version()
        return current > 0 and any(version > current for version, _ in _migrations())

    def _migrate(self) -> None:
        with self._lock:
            current = self._version()
            for version, sql in _migrations():
                if version <= current:
                    continue
                self._conn.execute("BEGIN")
                self._conn.execute(sql)
                self._conn.execute("INSERT INTO schema_version VALUES (?)", [version])
                self._conn.execute("COMMIT")

    def backup_to(self, target: Path) -> None:
        """Write a complete copy of the database to `target`, which must not exist.

        DuckDB does the copying: opening and closing our own file from Python would release
        the lock that keeps other processes out."""
        quoted = str(target).replace("'", "''")
        with self._lock:
            row = self._conn.execute("SELECT current_database()").fetchone()
            assert row is not None
            name = str(row[0]).replace('"', '""')
            self._conn.execute(f"ATTACH '{quoted}' AS backup_copy")
            try:
                self._conn.execute(f'COPY FROM DATABASE "{name}" TO backup_copy')
            finally:
                self._conn.execute("DETACH backup_copy")

    # -- registry -----------------------------------------------------------------------

    def upsert_series(self, series: SeriesDef) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO series_registry
                    (series_id, provider, provider_code, title, unit, frequency, description,
                     kind, currency)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (series_id) DO UPDATE SET
                    provider = excluded.provider, provider_code = excluded.provider_code,
                    title = excluded.title, unit = excluded.unit,
                    frequency = excluded.frequency, description = excluded.description,
                    kind = excluded.kind, currency = excluded.currency
                """,
                [
                    series.series_id,
                    series.provider,
                    series.provider_code,
                    series.title,
                    series.unit,
                    series.frequency,
                    series.description,
                    series.kind,
                    series.currency,
                ],
            )

    def list_series(self) -> list[SeriesDef]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT series_id, provider, provider_code, title, unit, frequency, description, "
                "kind, currency FROM series_registry ORDER BY series_id"
            ).fetchall()
        return [SeriesDef(*row) for row in rows]

    def get_series(self, series_id: str) -> SeriesDef | None:
        return next((s for s in self.list_series() if s.series_id == series_id), None)

    def resolve(self, query: str) -> SeriesDef | None:
        """Find a series by our id ("FX:USDCAD"), its code part ("USDCAD") or the provider's
        code ("FXUSDCAD"), case-insensitively. None if missing or ambiguous."""
        q = query.strip().upper()
        series = self.list_series()
        for s in series:
            if s.series_id.upper() == q:
                return s
        matches = [
            s
            for s in series
            if s.series_id.split(":", 1)[-1].upper() == q or s.provider_code.upper() == q
        ]
        return matches[0] if len(matches) == 1 else None

    def search(self, query: str, limit: int = 20) -> list[SeriesDef]:
        """Series whose id, provider code or title match every word of `query`, best first:
        exact code, then code prefix, then id/title word matches. Empty query lists nothing."""
        words = query.upper().split()
        if not words:
            return []
        scored: list[tuple[int, str, SeriesDef]] = []
        for s in self.list_series():
            code = s.series_id.split(":", 1)[-1].upper()
            haystack = f"{s.series_id} {s.provider_code} {s.title}".upper()
            if not all(w in haystack for w in words):
                continue
            if code == words[0] or s.provider_code.upper() == words[0]:
                rank = 0
            elif code.startswith(words[0]):
                rank = 1
            elif any(t.startswith(words[0]) for t in s.title.upper().split()):
                rank = 2
            else:
                rank = 3
            scored.append((rank, s.series_id, s))
        scored.sort(key=lambda t: (t[0], t[1]))
        return [s for _, _, s in scored[:limit]]

    # -- observations -------------------------------------------------------------------

    def upsert_observations(
        self,
        series_id: str,
        observations: Iterable[Observation],
        source: str,
        fetched_at: datetime,
    ) -> int:
        """Insert or replace values by date (providers revise data). Returns rows written."""
        rows = [(series_id, o.date, o.value, source, _to_db(fetched_at)) for o in observations]
        if not rows:
            return 0
        with self._lock:
            self._conn.executemany(
                """
                INSERT INTO observations VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (series_id, obs_date) DO UPDATE SET
                    value = excluded.value, source = excluded.source,
                    fetched_at = excluded.fetched_at
                """,
                rows,
            )
        return len(rows)

    def observations(
        self, series_id: str, start: date | None = None, end: date | None = None
    ) -> list[Observation]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT obs_date, value FROM observations
                WHERE series_id = ?
                  AND (?::DATE IS NULL OR obs_date >= ?::DATE)
                  AND (?::DATE IS NULL OR obs_date <= ?::DATE)
                ORDER BY obs_date
                """,
                [series_id, start, start, end, end],
            ).fetchall()
        return [Observation(date=d, value=v) for d, v in rows]

    # -- bars -------------------------------------------------------------------------

    def upsert_bars(
        self, series_id: str, bars: Iterable[Bar], source: str, fetched_at: datetime
    ) -> int:
        """Insert or replace bars by date. Returns rows written."""
        ts = _to_db(fetched_at)
        rows = [
            (series_id, b.date, b.open, b.high, b.low, b.close, b.adj_close, b.volume, source, ts)
            for b in bars
        ]
        if not rows:
            return 0
        with self._lock:
            self._conn.executemany(
                """
                INSERT INTO bars VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (series_id, bar_date) DO UPDATE SET
                    open = excluded.open, high = excluded.high, low = excluded.low,
                    close = excluded.close, adj_close = excluded.adj_close,
                    volume = excluded.volume, source = excluded.source,
                    fetched_at = excluded.fetched_at
                """,
                rows,
            )
        return len(rows)

    def bars(self, series_id: str, start: date | None = None, end: date | None = None) -> list[Bar]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT bar_date, open, high, low, close, adj_close, volume FROM bars
                WHERE series_id = ?
                  AND (?::DATE IS NULL OR bar_date >= ?::DATE)
                  AND (?::DATE IS NULL OR bar_date <= ?::DATE)
                ORDER BY bar_date
                """,
                [series_id, start, start, end, end],
            ).fetchall()
        return [Bar(*row) for row in rows]

    # -- across both kinds --------------------------------------------------------------

    def last_date(self, series_id: str) -> date | None:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT max(d) FROM (
                    SELECT max(obs_date) AS d FROM observations WHERE series_id = ?
                    UNION ALL
                    SELECT max(bar_date) AS d FROM bars WHERE series_id = ?
                )
                """,
                [series_id, series_id],
            ).fetchone()
        return row[0] if row else None

    def date_range(self, series_id: str) -> tuple[date | None, date | None]:
        """First and last date with data, from whichever table holds the series."""
        with self._lock:
            row = self._conn.execute(
                """
                SELECT min(d), max(d) FROM (
                    SELECT obs_date AS d FROM observations WHERE series_id = ?
                    UNION ALL
                    SELECT bar_date AS d FROM bars WHERE series_id = ?
                )
                """,
                [series_id, series_id],
            ).fetchone()
        return (row[0], row[1]) if row else (None, None)

    def latest(self, series_id: str, n: int = 2) -> list[tuple[date, float, float | None]]:
        """The last `n` (date, value, volume) rows, newest first. For bar series the value
        is the close as quoted; volume is None for value series."""
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT d, v, vol FROM (
                    SELECT obs_date AS d, value AS v, NULL::DOUBLE AS vol
                    FROM observations WHERE series_id = ?
                    UNION ALL
                    SELECT bar_date, close, volume FROM bars WHERE series_id = ?
                )
                ORDER BY d DESC LIMIT ?
                """,
                [series_id, series_id, n],
            ).fetchall()
        return [(d, v, vol) for d, v, vol in rows]

    def sources(self, series_id: str) -> list[str]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT source FROM observations WHERE series_id = ?
                UNION
                SELECT source FROM bars WHERE series_id = ?
                ORDER BY source
                """,
                [series_id, series_id],
            ).fetchall()
        return [r[0] for r in rows]

    # -- ingest runs --------------------------------------------------------------------

    def record_run(self, run: IngestRun) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO ingest_runs VALUES (?, ?, ?, ?, ?, ?)",
                [
                    run.series_id,
                    _to_db(run.started_at),
                    _to_db(run.finished_at),
                    run.status,
                    run.rows,
                    run.error,
                ],
            )

    def last_run(self, series_id: str, *, status: str | None = None) -> IngestRun | None:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT series_id, started_at, finished_at, status, rows, error
                FROM ingest_runs
                WHERE series_id = ? AND (?::TEXT IS NULL OR status = ?::TEXT)
                ORDER BY finished_at DESC LIMIT 1
                """,
                [series_id, status, status],
            ).fetchone()
        if not row:
            return None
        sid, started, finished, st, n, err = row
        return IngestRun(sid, _from_db(started), _from_db(finished), st, n, err)
