"""DuckDB-backed store for series, observations and ingest runs.

The rest of the app only talks to this class, so moving to Postgres/TimescaleDB later is
contained here. All timestamps are UTC; DuckDB stores them without a zone.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from importlib import resources
from pathlib import Path
from typing import Any

import duckdb

from market_terminal.domain.adjust import adjusted_closes
from market_terminal.domain.models import (
    Bar,
    CorporateAction,
    FetchedSeries,
    IngestRun,
    Observation,
    Revision,
    SeriesDef,
)
from market_terminal.store.backup import backup_before_migration
from market_terminal.store.news_store import NewsQueries
from market_terminal.store.portfolio_store import PortfolioQueries
from market_terminal.store.workspace_store import WorkspaceQueries

log = logging.getLogger(__name__)

MIGRATIONS_PACKAGE = "market_terminal.store.migrations"


class StoreLockedError(RuntimeError):
    """Another process (usually the running app) has the database open for writing."""


class DuplicateSeriesError(ValueError):
    """The id, or the source's own series, is already registered."""


class AmbiguousSymbolError(ValueError):
    """A short name matches several series."""

    def __init__(self, query: str, ids: list[str]) -> None:
        super().__init__(f"{query} matches several series: {', '.join(ids)}. Use the full id.")
        self.ids = ids


@dataclass(frozen=True)
class SeriesStatus:
    """What is stored for a series and how its fetches went."""

    first_date: date | None = None
    last_date: date | None = None
    sources: list[str] = field(default_factory=list)
    last_ok: datetime | None = None
    last_run: IngestRun | None = None


@dataclass(frozen=True)
class PeriodStats:
    """The latest bar's open/high/low (bar series only), the 52-week range, and the value
    a month ago, at the end of last year and a year ago (each the last one on or before)."""

    open: float | None = None
    high: float | None = None
    low: float | None = None
    high_52w: float | None = None
    low_52w: float | None = None
    month_ago: float | None = None
    year_end: float | None = None
    year_ago: float | None = None


@dataclass(frozen=True)
class HistoryBar:
    date: date
    #: None for value series, which only have a close.
    open: float | None
    high: float | None
    low: float | None
    close: float
    volume: float | None


@dataclass(frozen=True)
class PeriodHistory:
    """A series over a period up to its latest date, for small charts. `base` is the last
    value on or before the start, which changes over the period are measured from."""

    base: float | None = None
    #: Oldest first: one per date, or per week for long periods (dated by its last day).
    bars: list[HistoryBar] = field(default_factory=list)


#: Periods `period_history` offers -> their start, given `last`, the latest date. The value
#: on the start date itself is the base, as in `period_stats`.
PERIOD_STARTS = {
    "1M": "last - INTERVAL 1 MONTH",
    "3M": "last - INTERVAL 3 MONTH",
    "6M": "last - INTERVAL 6 MONTH",
    "YTD": "date_trunc('year', last) - INTERVAL 1 DAY",
    "1Y": "last - INTERVAL 1 YEAR",
    "5Y": "last - INTERVAL 5 YEAR",
}
WEEKLY_PERIODS = {"5Y"}

#: Unique indexes on series_registry: name -> expression.
UNIQUE_INDEXES = {
    "series_id_any_case": "upper(series_id)",
    "series_source": "provider, provider_code",
}

#: Tables holding a series' data, keyed by series_id.
DATA_TABLES = ("observations", "observation_revisions", "bars", "corporate_actions")

_COLUMNS = (
    "series_id, provider, provider_code, title, unit, frequency, description, kind, currency, "
    "source_name, attributes"
)


def _migrations() -> list[tuple[int, str]]:
    files = [f for f in resources.files(MIGRATIONS_PACKAGE).iterdir() if f.name.endswith(".sql")]
    return sorted((int(f.name.split("_", 1)[0]), f.read_text()) for f in files)


def _series(row: tuple[Any, ...]) -> SeriesDef:
    *fields, attributes = row
    return SeriesDef(*fields, attributes=json.loads(attributes or "{}"))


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
        #: Registered series that share an id or a source, one message each. Normally empty.
        self.duplicates = self._ensure_unique()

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

    def _ensure_unique(self) -> list[str]:
        """Create the unique indexes. Duplicates from before they existed are reported, not
        merged (saved workspaces may use either id), and leave that index out until fixed."""
        problems: list[str] = []
        with self._lock:
            existing = {
                r[0]
                for r in self._conn.execute("SELECT index_name FROM duckdb_indexes()").fetchall()
            }
            for name, columns in UNIQUE_INDEXES.items():
                if name in existing:
                    continue
                rows = self._conn.execute(
                    f"SELECT list(series_id ORDER BY series_id) FROM series_registry "
                    f"GROUP BY {columns} HAVING count(*) > 1"
                ).fetchall()
                if rows:
                    problems += [f"same series under several ids: {', '.join(r[0])}" for r in rows]
                    continue
                self._conn.execute(f"CREATE UNIQUE INDEX {name} ON series_registry ({columns})")
        for problem in problems:
            log.warning("series registry: %s", problem)
        return problems

    @contextmanager
    def _transaction(self) -> Iterator[None]:
        """Hold the lock and commit everything inside, or nothing."""
        with self._lock:
            self._conn.execute("BEGIN")
            try:
                yield
                self._conn.execute("COMMIT")
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise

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

    def add_series(self, series: SeriesDef) -> SeriesDef:
        """Register a new series; ids are stored in upper case. Raises DuplicateSeriesError
        if the id is taken or this source series is already registered."""
        series = replace(series, series_id=series.series_id.strip().upper())
        with self._transaction():
            clash = self._conn.execute(
                "SELECT series_id FROM series_registry "
                "WHERE upper(series_id) = ? OR (provider = ? AND provider_code = ?)",
                [series.series_id, series.provider, series.provider_code],
            ).fetchone()
            if clash:
                raise DuplicateSeriesError(
                    f"cannot add {series.series_id} ({series.provider} {series.provider_code}): "
                    f"already registered as {clash[0]}"
                )
            self._conn.execute(
                f"INSERT INTO series_registry ({_COLUMNS}) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                    series.source_name,
                    json.dumps(series.attributes),
                ],
            )
        return series

    def update_series(self, series: SeriesDef) -> None:
        """Update the details of a registered series. Never its id or source."""
        with self._lock:
            self._conn.execute(
                """
                UPDATE series_registry SET title = ?, unit = ?, frequency = ?, description = ?,
                    currency = ?, source_name = ?, attributes = ?
                WHERE series_id = ?
                """,
                [
                    series.title,
                    series.unit,
                    series.frequency,
                    series.description,
                    series.currency,
                    series.source_name,
                    json.dumps(series.attributes),
                    series.series_id,
                ],
            )

    def seed(self, catalog: Iterable[SeriesDef], source_names: dict[str, str]) -> None:
        """Bring the registry in line with the catalog and the providers' names. A catalog
        entry whose source changed keeps its id and its data until the next fetch replaces
        them. An entry that clashes with another series is logged and skipped."""
        for entry in catalog:
            entry = replace(entry, source_name=source_names.get(entry.provider, ""))
            stored = self.get_series(entry.series_id)
            try:
                if stored is None:
                    self.add_series(entry)
                    continue
                if (stored.provider, stored.provider_code) != (entry.provider, entry.provider_code):
                    self._switch_source(entry)
                self.update_series(
                    replace(
                        entry,
                        description=entry.description or stored.description,
                        attributes={**stored.attributes, **entry.attributes},
                    )
                )
            except DuplicateSeriesError as exc:
                log.warning("catalog: %s", exc)
        with self._lock:
            for provider, name in source_names.items():
                self._conn.execute(
                    "UPDATE series_registry SET source_name = ? "
                    "WHERE provider = ? AND source_name IS DISTINCT FROM ?",
                    [name, provider, name],
                )

    def _switch_source(self, entry: SeriesDef) -> None:
        other = self.find_by_source(entry.provider, entry.provider_code)
        if other is not None:
            raise DuplicateSeriesError(
                f"cannot switch {entry.series_id} to {entry.provider} {entry.provider_code}: "
                f"already registered as {other.series_id}"
            )
        with self._lock:
            self._conn.execute(
                "UPDATE series_registry SET provider = ?, provider_code = ?, kind = ?, "
                "replace_data = true WHERE series_id = ?",
                [entry.provider, entry.provider_code, entry.kind, entry.series_id],
            )

    def find_by_source(self, provider: str, provider_code: str) -> SeriesDef | None:
        return next(
            (
                s
                for s in self.list_series()
                if (s.provider, s.provider_code) == (provider, provider_code)
            ),
            None,
        )

    def history_state(self, series_id: str) -> tuple[datetime | None, bool]:
        """When the full history was last downloaded, and whether the stored data comes from
        a previous source and must be replaced."""
        with self._lock:
            row = self._conn.execute(
                "SELECT history_fetched_at, replace_data FROM series_registry WHERE series_id = ?",
                [series_id],
            ).fetchone()
        if row is None:
            return None, False
        return (_from_db(row[0]) if row[0] else None), bool(row[1])

    def list_series(self) -> list[SeriesDef]:
        with self._lock:
            rows = self._conn.execute(
                f"SELECT {_COLUMNS} FROM series_registry ORDER BY series_id"
            ).fetchall()
        return [_series(row) for row in rows]

    def get_series(self, series_id: str) -> SeriesDef | None:
        return next((s for s in self.list_series() if s.series_id == series_id), None)

    def resolve(self, query: str) -> SeriesDef | None:
        """Find a series by our id ("FX:USDCAD"), its code part ("USDCAD") or the provider's
        code ("FXUSDCAD"), case-insensitively. None if unknown; raises AmbiguousSymbolError
        if a short name fits several."""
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
        if len(matches) > 1:
            raise AmbiguousSymbolError(query.strip(), [s.series_id for s in matches])
        return matches[0] if matches else None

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

    # -- writing data -------------------------------------------------------------------

    def save(
        self,
        series_id: str,
        fetched: FetchedSeries,
        source: str,
        fetched_at: datetime,
        *,
        full: bool = False,
    ) -> int:
        """Write fetched data in one transaction: new dates are added, changed values
        replaced (and kept as revisions). Returns rows written. `full` says this is the whole
        history; it also clears data left from a previous source. Raises KeyError if the
        series isn't registered, so data never exists without a series."""
        ts = _to_db(fetched_at)
        with self._transaction():
            row = self._conn.execute(
                "SELECT replace_data FROM series_registry WHERE series_id = ?", [series_id]
            ).fetchone()
            if row is None:
                raise KeyError(f"unknown series {series_id}")
            if full:
                if row[0]:
                    self._delete_data(series_id)
                self._conn.execute(
                    "UPDATE series_registry SET history_fetched_at = ?, replace_data = false "
                    "WHERE series_id = ?",
                    [ts, series_id],
                )
            self._write_actions(series_id, fetched, source, ts)
            return self._write_observations(
                series_id, fetched.observations, source, ts
            ) + self._write_bars(series_id, fetched.bars, source, ts)

    def _delete_data(self, series_id: str) -> None:
        for table in DATA_TABLES:
            self._conn.execute(f"DELETE FROM {table} WHERE series_id = ?", [series_id])

    def delete_series(self, series_id: str) -> None:
        """Remove a series, all its data and its fetch history."""
        with self._transaction():
            self._delete_data(series_id)
            self._conn.execute("DELETE FROM ingest_runs WHERE series_id = ?", [series_id])
            self._conn.execute("DELETE FROM series_registry WHERE series_id = ?", [series_id])

    # Rows are passed as one list per column: DuckDB inserts those hundreds of times faster
    # than executemany, and this runs while holding the lock that readers need.

    def _write_observations(
        self, series_id: str, observations: list[Observation], source: str, ts: datetime
    ) -> int:
        by_date = {o.date: o.value for o in observations}
        if not by_date:
            return 0
        columns = [list(by_date), list(by_date.values())]
        self._conn.execute(
            """
            INSERT INTO observation_revisions
            SELECT o.series_id, o.obs_date, o.value, o.source, o.fetched_at, ?
            FROM observations o
            JOIN (SELECT unnest(?::DATE[]) AS d, unnest(?::DOUBLE[]) AS v) n ON o.obs_date = n.d
            WHERE o.series_id = ? AND o.value <> n.v
            """,
            [ts, *columns, series_id],
        )
        self._conn.execute(
            """
            INSERT INTO observations
            SELECT ?, unnest(?::DATE[]), unnest(?::DOUBLE[]), ?, ?::TIMESTAMP
            ON CONFLICT (series_id, obs_date) DO UPDATE SET
                value = excluded.value, source = excluded.source,
                fetched_at = excluded.fetched_at
            """,
            [series_id, *columns, source, ts],
        )
        return len(by_date)

    def _write_bars(self, series_id: str, bars: list[Bar], source: str, ts: datetime) -> int:
        rows = list({b.date: b for b in bars}.values())
        if not rows:
            return 0
        self._conn.execute(
            """
            INSERT INTO bars
            SELECT ?, unnest(?::DATE[]), unnest(?::DOUBLE[]), unnest(?::DOUBLE[]),
                   unnest(?::DOUBLE[]), unnest(?::DOUBLE[]), unnest(?::DOUBLE[]),
                   unnest(?::DOUBLE[]), ?, ?::TIMESTAMP
            ON CONFLICT (series_id, bar_date) DO UPDATE SET
                open = excluded.open, high = excluded.high, low = excluded.low,
                close = excluded.close, adj_close = excluded.adj_close,
                volume = excluded.volume, source = excluded.source,
                fetched_at = excluded.fetched_at
            """,
            [
                series_id,
                [b.date for b in rows],
                [b.open for b in rows],
                [b.high for b in rows],
                [b.low for b in rows],
                [b.close for b in rows],
                [b.adj_close for b in rows],
                [b.volume for b in rows],
                source,
                ts,
            ],
        )
        return len(rows)

    def _write_actions(
        self, series_id: str, fetched: FetchedSeries, source: str, ts: datetime
    ) -> None:
        """Replace the events within the fetched dates, so ones the provider withdrew or
        corrected don't linger."""
        if not fetched.bars:
            return
        first = min(b.date for b in fetched.bars)
        self._conn.execute(
            "DELETE FROM corporate_actions WHERE series_id = ? AND ex_date >= ?",
            [series_id, first],
        )
        events = {(a.ex_date, a.kind): a.value for a in fetched.actions if a.ex_date >= first}
        if not events:
            return
        self._conn.execute(
            "INSERT INTO corporate_actions SELECT ?, unnest(?::DATE[]), unnest(?::TEXT[]), "
            "unnest(?::DOUBLE[]), ?, ?::TIMESTAMP",
            [
                series_id,
                [day for day, _ in events],
                [kind for _, kind in events],
                list(events.values()),
                source,
                ts,
            ],
        )

    # -- observations -------------------------------------------------------------------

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

    def revisions(self, series_id: str) -> list[Revision]:
        """Values that were later changed by the provider, oldest date first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT obs_date, old_value, fetched_at, replaced_at FROM observation_revisions "
                "WHERE series_id = ? ORDER BY obs_date, replaced_at",
                [series_id],
            ).fetchall()
        return [Revision(d, v, _from_db(f), _from_db(r)) for d, v, f, r in rows]

    # -- bars -------------------------------------------------------------------------

    def bars(self, series_id: str, start: date | None = None, end: date | None = None) -> list[Bar]:
        """Daily bars with our own adjusted close. It is worked out over the whole history,
        because dividends after `end` change it too."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT bar_date, open, high, low, close, adj_close, volume FROM bars "
                "WHERE series_id = ? ORDER BY bar_date",
                [series_id],
            ).fetchall()
        stored = [Bar(*row) for row in rows]
        adjusted = adjusted_closes(stored, self.actions(series_id))
        return [
            replace(bar, adj_close=adj)
            for bar, adj in zip(stored, adjusted, strict=True)
            if (start is None or bar.date >= start) and (end is None or bar.date <= end)
        ]

    def actions(self, series_id: str) -> list[CorporateAction]:
        """Dividends, capital gains and splits, oldest first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT ex_date, kind, value FROM corporate_actions "
                "WHERE series_id = ? ORDER BY ex_date, kind",
                [series_id],
            ).fetchall()
        return [CorporateAction(*row) for row in rows]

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

    def period_stats(self, series_id: str) -> PeriodStats:
        """Range and reference values around the latest date, for W's live columns. Highs
        and lows use bar highs/lows where there are bars, else the values themselves."""
        with self._lock:
            row = self._conn.execute(
                """
                WITH s AS (
                    SELECT obs_date AS d, value AS v,
                           NULL::DOUBLE AS o, NULL::DOUBLE AS h, NULL::DOUBLE AS l
                    FROM observations WHERE series_id = ?
                    UNION ALL
                    SELECT bar_date, close, open, high, low FROM bars WHERE series_id = ?
                ),
                last AS (SELECT max(d) AS d FROM s)
                SELECT
                    (SELECT o FROM s, last WHERE s.d = last.d),
                    (SELECT h FROM s, last WHERE s.d = last.d),
                    (SELECT l FROM s, last WHERE s.d = last.d),
                    (SELECT max(coalesce(h, v)) FROM s, last
                        WHERE s.d > last.d - INTERVAL 1 YEAR),
                    (SELECT min(coalesce(l, v)) FROM s, last
                        WHERE s.d > last.d - INTERVAL 1 YEAR),
                    (SELECT v FROM s, last WHERE s.d <= last.d - INTERVAL 1 MONTH
                        ORDER BY s.d DESC LIMIT 1),
                    (SELECT v FROM s, last WHERE s.d < date_trunc('year', last.d)
                        ORDER BY s.d DESC LIMIT 1),
                    (SELECT v FROM s, last WHERE s.d <= last.d - INTERVAL 1 YEAR
                        ORDER BY s.d DESC LIMIT 1)
                """,
                [series_id, series_id],
            ).fetchone()
        return PeriodStats(*row) if row else PeriodStats()

    def period_history(self, series_ids: list[str], period: str) -> dict[str, PeriodHistory]:
        """Several series over one of PERIOD_STARTS, in a single query each for the points
        and the bases. Prices are split-adjusted, as quoted. Series without data are left out."""
        start = PERIOD_STARTS[period]
        bucket = "date_trunc('week', d)" if period in WEEKLY_PERIODS else "d"
        source = f"""
            WITH s AS (
                SELECT series_id, obs_date AS d, NULL::DOUBLE AS o, NULL::DOUBLE AS h,
                       NULL::DOUBLE AS l, value AS c, NULL::DOUBLE AS v
                FROM observations WHERE list_contains($ids, series_id)
                UNION ALL
                SELECT series_id, bar_date, open, high, low, close, volume
                FROM bars WHERE list_contains($ids, series_id)
            ),
            ends AS (SELECT series_id, max(d) AS last FROM s GROUP BY series_id),
            w AS (SELECT s.*, {start} AS start FROM s JOIN ends USING (series_id))
        """
        with self._lock:
            points = self._conn.execute(
                f"""{source}
                SELECT series_id, max(d), arg_min(o, d), max(h), min(l), arg_max(c, d), sum(v)
                FROM w WHERE d > start
                GROUP BY series_id, {bucket} ORDER BY series_id, max(d)
                """,
                {"ids": series_ids},
            ).fetchall()
            bases = self._conn.execute(
                f"{source} SELECT series_id, arg_max(c, d) FROM w WHERE d <= start GROUP BY 1",
                {"ids": series_ids},
            ).fetchall()
        base = dict(bases)
        bars: dict[str, list[HistoryBar]] = {}
        for series_id, *values in points:
            bars.setdefault(series_id, []).append(HistoryBar(*values))
        return {id_: PeriodHistory(base.get(id_), found) for id_, found in bars.items()}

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

    def overview(self, series_id: str | None = None) -> dict[str, SeriesStatus]:
        """Dates, sources and last fetches of one series or of all, in a single query.
        Series without data or fetches are left out."""
        with self._lock:
            rows = self._conn.execute(
                """
                WITH data AS (
                    SELECT series_id, obs_date AS d, source FROM observations
                    WHERE $id IS NULL OR series_id = $id
                    UNION ALL
                    SELECT series_id, bar_date, source FROM bars
                    WHERE $id IS NULL OR series_id = $id
                ),
                dates AS (
                    SELECT series_id, min(d) AS first, max(d) AS last,
                           list_sort(list(DISTINCT source)) AS sources
                    FROM data GROUP BY series_id
                ),
                runs AS (
                    SELECT series_id, started_at, finished_at, status, rows, error,
                           max(finished_at) FILTER (status = 'ok')
                               OVER (PARTITION BY series_id) AS ok_at
                    FROM ingest_runs
                    WHERE $id IS NULL OR series_id = $id
                    QUALIFY row_number()
                        OVER (PARTITION BY series_id ORDER BY finished_at DESC) = 1
                )
                SELECT coalesce(dates.series_id, runs.series_id), first, last, sources, ok_at,
                       started_at, finished_at, status, rows, error
                FROM dates FULL JOIN runs ON dates.series_id = runs.series_id
                """,
                {"id": series_id},
            ).fetchall()
        return {
            sid: SeriesStatus(
                first_date=first,
                last_date=last,
                sources=sources or [],
                last_ok=_from_db(ok_at) if ok_at else None,
                last_run=IngestRun(sid, _from_db(started), _from_db(finished), status, n, error)
                if finished
                else None,
            )
            for sid, first, last, sources, ok_at, started, finished, status, n, error in rows
        }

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
