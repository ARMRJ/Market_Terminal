"""Ingest: pull from providers into the store. The API never calls providers directly."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from market_terminal.domain.models import IngestRun
from market_terminal.domain.ports import SeriesProvider
from market_terminal.store import SeriesStore

log = logging.getLogger(__name__)

# Re-fetch this far back on each run: providers revise recent values.
REVISION_WINDOW = timedelta(days=7)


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
        start = last - REVISION_WINDOW if last else None
        try:
            fetched = provider.fetch(series.provider_code, start)
        except Exception as exc:  # any provider failure is recorded, not fatal
            log.warning("ingest %s failed: %s", series_id, exc)
            return self._record(series_id, started, 0, f"{type(exc).__name__}: {exc}")

        rows = self._store.upsert_observations(
            series_id, fetched.observations, provider.source_label, self._now()
        )
        # Keep provider metadata when it publishes some; our catalog title stays.
        self._store.upsert_series(
            replace(
                series,
                unit=fetched.unit or series.unit,
                frequency=fetched.frequency or series.frequency,
                description=fetched.description or series.description,
            )
        )
        return self._record(series_id, started, rows, None)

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
