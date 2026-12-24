"""Ingest: pull from providers into the store. The API never calls providers directly."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Iterable
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from market_terminal.domain.adjust import worst_difference
from market_terminal.domain.instruments import check_details, class_for
from market_terminal.domain.models import FetchedSeries, IngestRun, SeriesDef, parse_frequency
from market_terminal.domain.ports import DetailsLookup, SeriesProvider, SymbolLookup
from market_terminal.store import DuplicateSeriesError, SeriesStore

log = logging.getLogger(__name__)

# Re-fetch this far back on each run: providers revise recent values.
REVISION_WINDOW = timedelta(days=7)

# Warn when our adjusted close and the provider's differ by more than this.
ADJUSTED_CLOSE_TOLERANCE = 0.005

# Asset classes whose provider has a written description.
DESCRIBED = {"EQ", "ETF", "FUND"}


class IngestService:
    def __init__(
        self,
        store: SeriesStore,
        providers: dict[str, SeriesProvider],
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._providers = providers
        self._now = clock
        #: Series a screen asked quotes for, and when it last asked (see `watch`).
        self._watched: dict[str, datetime] = {}
        self._watch_lock = threading.Lock()

    def watch(self, series_ids: Iterable[str]) -> None:
        """Note that a screen (MON) is showing these series now, so `refresh_watched`
        keeps them fresh during the day. Forgotten once nobody asks for a while."""
        now = self._now()
        with self._watch_lock:
            for sid in series_ids:
                self._watched[sid] = now

    def refresh_watched(self, max_age: timedelta, watched_within: timedelta) -> list[IngestRun]:
        """Re-ingest bar series asked for within `watched_within` whose last successful run
        is older than `max_age`. Value series (central bank, macro) publish once a day at
        most and are left to the daily schedule."""
        now = self._now()
        with self._watch_lock:
            self._watched = {s: t for s, t in self._watched.items() if now - t <= watched_within}
            watched = list(self._watched)
        due = []
        for sid in watched:
            series = self._store.get_series(sid)
            if series is None or series.kind != "bars":
                continue
            ok = self._store.last_run(sid, status="ok")
            if ok is None or now - ok.finished_at >= max_age:
                due.append(sid)
        return [self.ingest(sid) for sid in due]

    def ingest(self, series_id: str) -> IngestRun:
        """Fetch new (and recently revised) values for one series. Never raises for provider
        failures: the error is recorded as a run and returned."""
        series = self._store.get_series(series_id)
        if series is None:
            raise KeyError(f"unknown series {series_id}")
        provider = self._providers.get(series.provider)
        started = self._now()
        if provider is None:
            return self._record(series_id, started, 0, f"no provider named {series.provider!r}")

        last = self._store.last_date(series_id)
        _, replaced = self._store.history_state(series_id)
        start = last - REVISION_WINDOW if last and not replaced else None
        try:
            fetched = provider.fetch(series.provider_code, start)
        except Exception as exc:  # any provider failure is recorded, not fatal
            log.warning("ingest %s failed: %s", series_id, exc)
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

    def ingest_all(self) -> list[IngestRun]:
        return [self.ingest(s.series_id) for s in self._store.list_series()]

    def ingest_stale(self, max_age: timedelta) -> list[IngestRun]:
        """Ingest series with no successful run within `max_age` (used at startup)."""
        now = self._now()
        stale = []
        for s in self._store.list_series():
            ok = self._store.last_run(s.series_id, status="ok")
            if ok is None or now - ok.finished_at >= max_age:
                stale.append(s.series_id)
        return [self.ingest(sid) for sid in stale]

    def _with_details(self, series: SeriesDef, provider: SeriesProvider) -> SeriesDef:
        """Add the company summary, sector and industry, if the provider has them. Nice to
        have: a failure is logged and the series is left as it was."""
        if series.asset_class not in DESCRIBED or not isinstance(provider, DetailsLookup):
            return series
        try:
            found = provider.details(series.provider_code)
        except Exception as exc:
            log.warning("no description for %s: %s", series.series_id, exc)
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
