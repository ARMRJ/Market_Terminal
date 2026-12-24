"""Weather for a place: asks the sources, caches their answers, merges them."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
from typing import Any

from market_terminal.domain.weather import Alert, GlobalWeather, OfficialWeather, Place, Report
from market_terminal.weather.merge import Merged, merge

log = logging.getLogger(__name__)

REPORT_TTL_S = 600.0
ALERTS_TTL_S = 120.0
PLACES_TTL_S = 86400.0
#: After a failure, serve the last answer and wait this long before asking again.
RETRY_S = 60.0
#: Drop answers nobody has asked for in this long.
KEEP_S = 86400.0


@dataclass
class _Entry:
    value: Any = None
    #: When `value` was fetched; None if it never was.
    fetched_at: datetime | None = None
    error: str | None = None
    next_try: float = 0.0
    used: float = 0.0


@dataclass(frozen=True)
class PlaceWeather:
    merged: Merged
    official: Report | None
    #: None: this country's alerts aren't covered.
    alerts: list[Alert] | None
    #: When the alerts were last read, and whether the latest attempt failed.
    alerts_at: datetime | None
    alerts_error: str | None
    #: Oldest answer used above.
    fetched_at: datetime | None
    errors: list[str]


class WeatherService:
    def __init__(
        self,
        official: OfficialWeather,
        world: GlobalWeather,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.official = official
        self.world = world
        self._clock = clock
        self._now = now
        self._cache: dict[tuple[Any, ...], _Entry] = {}
        self._lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="weather")

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)

    def _get(
        self, key: tuple[Any, ...], ttl: float, label: str, fetch: Callable[[], Any]
    ) -> _Entry:
        """The cached answer for `key`, fetched again after `ttl`. A failure keeps the last
        answer and records why."""
        with self._lock:
            now = self._clock()
            self._cache = {k: e for k, e in self._cache.items() if now - e.used <= KEEP_S}
            old = self._cache.get(key)
            if old is not None:
                old.used = now
                if now < old.next_try:
                    return old
        try:
            entry = _Entry(fetch(), self._now(), None, now + ttl, now)
        except Exception as e:
            log.warning("Weather request to %s failed: %s", label, e)
            entry = _Entry(
                old.value if old else None,
                old.fetched_at if old else None,
                f"Could not reach {label}",
                now + RETRY_S,
                now,
            )
        with self._lock:
            self._cache[key] = entry
        return entry

    def places(self, query: str) -> tuple[list[Place], str | None]:
        query = " ".join(query.split())
        entry = self._get(
            ("places", query.lower()),
            PLACES_TTL_S,
            self.world.source_label,
            lambda: self.world.places(query),
        )
        return entry.value or [], entry.error

    def weather(self, lat: float, lon: float, country: str, timezone: tzinfo) -> PlaceWeather:
        at = (round(lat, 3), round(lon, 3), str(timezone))
        covered = country.upper() == self.official.country_code
        world = self._pool.submit(
            self._get,
            ("world", *at),
            REPORT_TTL_S,
            self.world.source_label,
            lambda: self.world.report(lat, lon, timezone),
        )
        official = alerts = None
        if covered:
            label = self.official.source_label
            site = self._pool.submit(
                self._get,
                ("official", *at),
                REPORT_TTL_S,
                label,
                lambda: self.official.report(lat, lon, timezone),
            )
            alerts = self._get(
                ("alerts", *at), ALERTS_TTL_S, label, lambda: self.official.alerts(lat, lon)
            )
            official = site.result()
        model = world.result()
        used = [e for e in (official, model) if e is not None]
        report: Report | None = official.value if official else None
        return PlaceWeather(
            merged=merge(report, model.value, self._now(), timezone),
            official=report,
            alerts=(alerts.value or []) if alerts else None,
            alerts_at=alerts.fetched_at if alerts else None,
            alerts_error=alerts.error if alerts else None,
            fetched_at=min((e.fetched_at for e in used if e.fetched_at), default=None),
            errors=[e.error for e in used if e.error],
        )
