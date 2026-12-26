"""Ingest: pull from providers into the store. The API never calls providers directly.

Each fetch asks only for what may be missing: nothing if the series is up to date
(freshness.py), otherwise the days after the last stored one plus a short overlap for
revisions. The whole history is downloaded on first use, when a split restated old prices,
when the series moved to another source, and every 90 days.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

from market_terminal.domain.adjust import worst_difference
from market_terminal.domain.instruments import check_details, class_for
from market_terminal.domain.models import FetchedSeries, IngestRun, SeriesDef, parse_frequency
from market_terminal.domain.ports import (
    DetailsLookup,
    RateLimitedError,
    SeriesProvider,
    SymbolLookup,
)
from market_terminal.ingest.freshness import SLOW, is_due
from market_terminal.store import DuplicateSeriesError, SeriesStore

log = logging.getLogger(__name__)

# Re-fetch this far back on each run: providers revise recent values.
VALUES_OVERLAP = timedelta(days=7)
BARS_OVERLAP = timedelta(days=14)  # also shows whether old prices were restated
SLOW_OVERLAP = timedelta(days=3 * 365)  # monthly and slower: a few dozen rows
# Download the whole history again this often, for corrections older than the overlap.
HISTORY_MAX_AGE = timedelta(days=90)
# Relative difference in a close that means the provider restated its prices.
CLOSE_TOLERANCE = 1e-5
# The daily, startup and command-line updates skip bars fetched this recently.
SCHEDULED_BAR_AGE = timedelta(hours=1)

# Warn when our adjusted close and the provider's differ by more than this.
ADJUSTED_CLOSE_TOLERANCE = 0.005

# Asset classes whose provider has a written description.
DESCRIBED = {"EQ", "ETF", "FUND"}


def _overlap(series: SeriesDef) -> timedelta:
    if series.kind == "bars":
        return BARS_OVERLAP
    return SLOW_OVERLAP if series.frequency in SLOW else VALUES_OVERLAP


class IngestService:
    def __init__(
        self,
        store: SeriesStore,
        providers: dict[str, SeriesProvider],
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        quote_refresh: timedelta = timedelta(minutes=5),
        background: bool = False,
    ) -> None:
        """`quote_refresh`: how old prices may get while a screen shows them. `background`
        lets `update_if_due` start fetches; off, it does nothing (tests, command line)."""
        self._store = store
        self._providers = providers
        self._now = clock
        #: Series a screen asked quotes for, and when it last asked (see `watch`).
        self._watched: dict[str, datetime] = {}
        self._quote_refresh = quote_refresh
        self._pool = ThreadPoolExecutor(2, "update") if background else None
        self._closed = False
        #: Series queued or being fetched in the background.
        self._updating: set[str] = set()
        #: One per series, held during its fetch so two never overlap.
        self._series_locks: dict[str, threading.Lock] = {}
        #: Providers that refused a request, and when to try them again.
        self._limited: dict[str, datetime] = {}
        #: Guards the four collections above; held only briefly.
        self._state_lock = threading.Lock()

    def watch(self, series_ids: Iterable[str]) -> None:
        """Note that a screen (W) is showing these series now, so `refresh_watched`
        keeps them fresh during the day. Forgotten once nobody asks for a while."""
        now = self._now()
        with self._state_lock:
            for sid in series_ids:
                self._watched[sid] = now

    def refresh_watched(self, watched_within: timedelta) -> list[IngestRun]:
        """Update the bar series asked for within `watched_within` that are due. Value series
        (central bank, macro) publish once a day at most and are left to the daily schedule."""
        now = self._now()
        with self._state_lock:
            self._watched = {s: t for s, t in self._watched.items() if now - t <= watched_within}
            watched = set(self._watched)
        bars = [s.series_id for s in self._store.list_series() if s.kind == "bars"]
        return self._ingest_if_due([sid for sid in bars if sid in watched])

    def ingest_due(self, bar_max_age: timedelta = SCHEDULED_BAR_AGE) -> list[IngestRun]:
        """Update every series that may be missing data (daily job, startup, `make ingest`)."""
        return self._ingest_if_due([s.series_id for s in self._store.list_series()], bar_max_age)

    def _ingest_if_due(
        self, series_ids: Iterable[str], bar_max_age: timedelta | None = None
    ) -> list[IngestRun]:
        runs: list[IngestRun] = []
        for sid in series_ids:
            with self._series_lock(sid):  # checked inside: another thread may just have done it
                if self._due(sid, bar_max_age):
                    runs.append(self._ingest(sid))
        return runs

    def _due(self, series_id: str, bar_max_age: timedelta | None = None) -> bool:
        series = self._store.get_series(series_id)
        if series is None or self.limited_for(series.provider):
            return False
        last_run = self._store.last_run(series_id)
        history_at, replaced = self._store.history_state(series_id)
        failed = last_run is not None and last_run.status == "error"
        if (history_at is None or replaced) and not failed:
            return True  # the whole history is still to be downloaded
        return is_due(
            series,
            self._store.last_date(series_id),
            self._store.last_run(series_id, status="ok"),
            last_run,
            self._now(),
            bar_max_age if bar_max_age is not None else self._quote_refresh,
        )

    def limited_for(self, provider: str) -> float:
        """Seconds until `provider` should be asked again after a rate limit; 0 if now."""
        with self._state_lock:
            until = self._limited.get(provider)
        return max(0.0, (until - self._now()).total_seconds()) if until else 0.0

    def _note_limit(self, provider: str, exc: Exception) -> None:
        if isinstance(exc, RateLimitedError):
            with self._state_lock:
                self._limited[provider] = self._now() + timedelta(seconds=exc.retry_after)

    # -- background updates -----------------------------------------------------------------

    def update_if_due(self, series_id: str) -> bool:
        """Called when a screen reads a series: queue an update if data may be missing, and
        return at once. True if one is queued or running."""
        if self._pool is None:
            return False
        if self.is_updating(series_id):
            return True
        if not self._due(series_id):
            return False
        with self._state_lock:
            if series_id in self._updating:
                return True
            try:
                self._pool.submit(self._update, series_id)
            except RuntimeError:  # shutting down
                return False
            self._updating.add(series_id)
        return True

    def is_updating(self, series_id: str) -> bool:
        with self._state_lock:
            return series_id in self._updating

    def _update(self, series_id: str) -> None:
        try:
            self._ingest_if_due([series_id])
        except Exception:
            if not self._closed:  # the store may close under us at exit
                log.exception("background update of %s failed", series_id)
        finally:
            with self._state_lock:
                self._updating.discard(series_id)

    def close(self) -> None:
        """Drop queued updates. Call before closing the store."""
        self._closed = True
        if self._pool is not None:
            self._pool.shutdown(wait=False, cancel_futures=True)

    def _series_lock(self, series_id: str) -> threading.Lock:
        with self._state_lock:
            return self._series_locks.setdefault(series_id, threading.Lock())

    # -- fetching ---------------------------------------------------------------------------

    def ingest(self, series_id: str) -> IngestRun:
        """Fetch new (and recently revised) values for one series now, due or not. Never
        raises for provider failures: the error is recorded as a run and returned."""
        with self._series_lock(series_id):
            return self._ingest(series_id)

    def _ingest(self, series_id: str) -> IngestRun:
        series = self._store.get_series(series_id)
        if series is None:
            raise KeyError(f"unknown series {series_id}")
        provider = self._providers.get(series.provider)
        started = self._now()
        if provider is None:
            return self._record(series_id, started, 0, f"no provider named {series.provider!r}")

        last = self._store.last_date(series_id)
        history_at, replaced = self._store.history_state(series_id)
        start = None  # the whole history
        if (
            last is not None
            and history_at is not None
            and not replaced
            and started - history_at < HISTORY_MAX_AGE
        ):
            start = last - _overlap(series)
        try:
            fetched = provider.fetch(series.provider_code, start)
            if start is not None and self._history_changed(series_id, fetched, start, last):
                log.info("%s: prices were restated, downloading the whole history", series_id)
                start = None
                fetched = provider.fetch(series.provider_code, None)
        except Exception as exc:  # any provider failure is recorded, not fatal
            log.warning("ingest %s failed: %s", series_id, exc)
            self._note_limit(series.provider, exc)
            return self._record(series_id, started, 0, f"{type(exc).__name__}: {exc}")

        if replaced and not (fetched.observations or fetched.bars):
            # Keep the old source's data rather than replace it with nothing.
            return self._record(series_id, started, 0, "the new source returned no data")
        rows = self._store.save(
            series_id, fetched, provider.source_label, self._now(), full=start is None
        )
        if start is None:
            self._check_adjusted_close(series_id, fetched)
            series = self._with_details(series, provider)
        # Our own details win; the provider's only fill blanks.
        self._store.update_series(
            replace(
                series,
                unit=series.unit or fetched.unit,
                frequency=series.frequency or parse_frequency(fetched.frequency),
                description=series.description or fetched.description,
                source_name=provider.source_label,
            )
        )
        return self._record(series_id, started, rows, None)

    def register(self, symbol: str) -> SeriesDef | None:
        """Find `symbol` in the registry, or register it from the first provider that knows
        it and ingest its history. None if no provider knows it.

        Raises AmbiguousSymbolError if a short name fits several series, DuplicateSeriesError
        if its id belongs to a series from another source, and whatever the provider raises if
        it can't be reached (the caller reports it).
        """
        existing = self._store.resolve(symbol)
        if existing is not None:
            return existing
        for provider in self._providers.values():
            if not isinstance(provider, SymbolLookup):
                continue
            info = provider.lookup(symbol)
            if info is None:
                continue
            known = self._store.find_by_source(provider.name, info.symbol)
            if known is not None:  # typed under another name the provider also accepts
                return known
            series = SeriesDef(
                series_id=info.series_id,
                provider=provider.name,
                provider_code=info.symbol,
                title=info.title,
                unit=info.currency,
                frequency="Daily",
                kind="bars",
                currency=info.currency,
                source_name=provider.source_label,
                attributes={"exchange": info.exchange} if info.exchange else {},
            )
            check_details(series)
            try:
                series = self._store.add_series(series)
            except DuplicateSeriesError:
                # Another panel may have added it while we were looking it up.
                known = self._store.find_by_source(provider.name, info.symbol)
                if known is None:
                    raise
                return known
            log.info("registered %s from %s", series.series_id, provider.name)
            self.ingest(series.series_id)
            return self._store.get_series(series.series_id)  # with the details it fetched
        return None

    def remove(self, series_id: str) -> None:
        """Delete a series and all its data, after any fetch in progress."""
        with self._series_lock(series_id):
            self._store.delete_series(series_id)

    def _history_changed(
        self, series_id: str, fetched: FetchedSeries, start: date, last: date | None
    ) -> bool:
        """Whether the provider restated old prices, as it does after a split: a new split,
        or closes in the overlap that no longer match ours. The last stored day is ignored,
        because it may have been fetched while the market was open."""
        if not fetched.bars:
            return False
        known = {a for a in self._store.actions(series_id) if a.kind == "split"}
        if any(a.kind == "split" and a not in known for a in fetched.actions):
            return True
        stored = {b.date: b.close for b in self._store.bars(series_id, start)}
        pairs = [
            (b.close, stored[b.date]) for b in fetched.bars if b.date in stored and b.date != last
        ]
        if not pairs:
            return True  # nothing to compare, so we can't tell
        return any(abs(new - old) > CLOSE_TOLERANCE * abs(old) for new, old in pairs)

    def _with_details(self, series: SeriesDef, provider: SeriesProvider) -> SeriesDef:
        """Add the company summary, sector and industry, if the provider has them. Nice to
        have: a failure is logged and the series is left as it was."""
        if series.asset_class not in DESCRIBED or not isinstance(provider, DetailsLookup):
            return series
        try:
            found = provider.details(series.provider_code)
        except Exception as exc:
            log.warning("no description for %s: %s", series.series_id, exc)
            self._note_limit(series.provider, exc)
            return series
        known = class_for(series.series_id).detail_names
        extra = {"sector": found.sector, "industry": found.industry}
        return replace(
            series,
            description=found.description or series.description,
            attributes={
                **series.attributes,
                **{name: value for name, value in extra.items() if value and name in known},
            },
        )

    def _check_adjusted_close(self, series_id: str, fetched: FetchedSeries) -> None:
        """Compare our adjusted close with the provider's: a gap points at a bad dividend."""
        worst = worst_difference(fetched.bars, fetched.actions)
        if worst is not None and worst[1] > ADJUSTED_CLOSE_TOLERANCE:
            log.warning(
                "%s: our adjusted close differs from the provider's by up to %.1f%% (%s)",
                series_id,
                worst[1] * 100,
                worst[0],
            )

    def _record(self, series_id: str, started: datetime, rows: int, error: str | None) -> IngestRun:
        run = IngestRun(
            series_id=series_id,
            started_at=started,
            finished_at=self._now(),
            status="error" if error else "ok",
            rows=rows,
            error=error,
        )
        self._store.record_run(run)
        return run
