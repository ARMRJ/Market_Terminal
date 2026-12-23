"""Live aircraft positions for FLY.

Not stored: positions change every few seconds and aren't time series, so this passes the
source's answer through a short cache instead of going through ingest. The cache is what
keeps us inside the source's daily credits: however many panels poll and however fast the
user pans, each (rounded) area is fetched at most once per `min_interval`, and after a 429
nothing is fetched until the source says so.
"""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Callable
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict

from market_terminal.domain.models import BBox, FlightRoute, FlightSnapshot, FlightState
from market_terminal.domain.ports import FlightSource, RateLimitedError, RouteSource

router = APIRouter(prefix="/flights", tags=["flights"])

#: Boxes bigger than this cost as much as the whole world, so ask for the world instead:
#: one cached answer then serves every view.
WORLD_AREA = 400.0
#: Drop cached answers older than this.
CACHE_MAX_AGE_S = 300.0


class Flight(BaseModel):
    icao24: str
    callsign: str
    origin_country: str
    lon: float
    lat: float
    #: Metres. Barometric, and geometric (GPS) when reported.
    baro_altitude: float | None
    geo_altitude: float | None
    on_ground: bool
    #: Ground speed, m/s.
    velocity: float | None
    #: Track over ground, degrees clockwise from north.
    true_track: float | None
    #: m/s, positive climbing.
    vertical_rate: float | None
    squawk: str | None
    #: Unix seconds of the last position report and of the last message of any kind.
    time_position: int | None
    last_contact: int
    category: int | None


class FlightsResponse(BaseModel):
    #: Unix seconds the positions are valid for. None if nothing was ever fetched.
    time: int | None
    flights: list[Flight]
    #: Requests the source still allows today, if it says.
    credits_remaining: int | None
    #: Seconds until the source accepts requests again (after a rate limit), else None.
    retry_after: float | None
    #: Shortest useful poll interval, seconds.
    min_interval: float
    source: str
    #: Why the data is missing or older than it should be.
    error: str | None


def normalize_bbox(lat_min: float, lon_min: float, lat_max: float, lon_max: float) -> BBox | None:
    """The requested view as a clean box: latitudes clamped, rounded outward to whole
    degrees, longitudes shifted into [-180, 180]. None (the whole world) for views that
    cross the antimeridian or span every longitude."""
    lat_lo, lat_hi = sorted((lat_min, lat_max))
    lon_lo, lon_hi = sorted((lon_min, lon_max))
    if lon_hi - lon_lo >= 360:
        return None
    shift = math.floor((lon_lo + 180) / 360) * 360  # a map can scroll past +-180
    lon_lo, lon_hi = lon_lo - shift, lon_hi - shift
    if lon_hi > 180:
        return None
    box = BBox(
        lat_min=max(-90.0, float(math.floor(lat_lo))),
        lon_min=max(-180.0, float(math.floor(lon_lo))),
        lat_max=min(90.0, float(math.ceil(lat_hi))),
        lon_max=min(180.0, float(math.ceil(lon_hi))),
    )
    if box.lat_max <= box.lat_min or box.lon_max <= box.lon_min:
        return None
    return box


def fetch_box(view: BBox | None) -> BBox | None:
    """What to ask the source for: the view, or the whole world when the view would cost
    as much (one cached world answer then serves every large view)."""
    return None if view is None or view.area > WORLD_AREA else view


def _inside(s: FlightState, box: BBox) -> bool:
    return box.lat_min <= s.lat <= box.lat_max and box.lon_min <= s.lon <= box.lon_max


class FlightFeed:
    """Caches the source's answers per box and backs off after rate limits."""

    def __init__(
        self,
        source: FlightSource,
        min_interval: float | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.source = source
        self.min_interval = max(min_interval or 0.0, source.min_interval)
        self._now = clock
        self._cache: dict[BBox | None, tuple[float, FlightSnapshot]] = {}
        self._blocked_until = 0.0
        self._credits: int | None = None
        self._lock = threading.Lock()

    def _cached(self, key: BBox | None, max_age: float) -> FlightSnapshot | None:
        """A cached answer for `key` no older than `max_age`; a world answer covers any box."""
        now = self._now()
        for k in (key, None):
            hit = self._cache.get(k)
            if hit and now - hit[0] <= max_age:
                return hit[1]
        return None

    def get(self, view: BBox | None) -> FlightsResponse:
        """Aircraft in `view` (the whole world if None)."""
        key = fetch_box(view)
        with self._lock:
            fresh = self._cached(key, self.min_interval)
            if fresh is not None:
                return self._response(fresh, view)
            now = self._now()
            if now < self._blocked_until:
                return self._response(
                    self._cached(key, CACHE_MAX_AGE_S),
                    view,
                    retry_after=self._blocked_until - now,
                    error=f"{self.source.source_label} request limit reached; "
                    "showing the last positions",
                )
            try:
                snap = self.source.states(key)
            except RateLimitedError as e:
                self._blocked_until = now + e.retry_after
                return self._response(
                    self._cached(key, CACHE_MAX_AGE_S),
                    view,
                    retry_after=e.retry_after,
                    error=str(e),
                )
            except Exception as e:  # network or HTTP error: keep what we had
                return self._response(
                    self._cached(key, CACHE_MAX_AGE_S),
                    view,
                    error=f"Could not reach {self.source.source_label}: {e}",
                )
            self._cache = {k: v for k, v in self._cache.items() if now - v[0] <= CACHE_MAX_AGE_S}
            self._cache[key] = (now, snap)
            if snap.credits_remaining is not None:
                self._credits = snap.credits_remaining
            return self._response(snap, view)

    def _response(
        self,
        snap: FlightSnapshot | None,
        view: BBox | None,
        retry_after: float | None = None,
        error: str | None = None,
    ) -> FlightsResponse:
        states = snap.states if snap else []
        if view is not None:
            states = [s for s in states if _inside(s, view)]
        return FlightsResponse(
            time=snap.time if snap else None,
            flights=[Flight(**vars(s)) for s in states],
            credits_remaining=self._credits,
            retry_after=retry_after,
            min_interval=self.min_interval,
            source=self.source.source_label,
            error=error,
        )


def get_feed(request: Request) -> FlightFeed:
    return request.app.state.flights


FeedDep = Annotated[FlightFeed, Depends(get_feed)]


@router.get("")
def get_flights(
    feed: FeedDep,
    lamin: Annotated[float, Query(ge=-90, le=90)] = -90,
    lomin: float = -180,
    lamax: Annotated[float, Query(ge=-90, le=90)] = 90,
    lomax: float = 180,
) -> FlightsResponse:
    """Aircraft inside the box (degrees), rounded outward to whole degrees. Boxes larger
    than 400 square degrees are served from a whole-world fetch, filtered to the box; boxes
    crossing the antimeridian get the whole world."""
    return feed.get(normalize_bbox(lamin, lomin, lamax, lomax))


# -- route and times of one flight (details panel) ---------------------------------------

#: Keep an answer this long: times get revised during a flight, routes don't change.
ROUTE_TTL_S = 600.0
#: Don't ask again about an unknown flight for this long (saves the lookup quota).
ROUTE_MISS_TTL_S = 1800.0


class _Attrs(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class AirportInfo(_Attrs):
    icao: str | None
    iata: str | None
    name: str
    city: str | None
    country: str | None
    lat: float | None
    lon: float | None
    #: IANA time zone, e.g. "America/Toronto", when known.
    timezone: str | None


class TimePoint(_Attrs):
    utc: datetime
    #: The same instant in the airport's local time, ISO 8601 with offset.
    local: str | None


class LegInfo(_Attrs):
    scheduled: TimePoint | None
    #: Latest estimate, or the actual gate time once it happened.
    revised: TimePoint | None
    #: Actual takeoff (departure) or landing (arrival).
    runway: TimePoint | None
    predicted: TimePoint | None
    terminal: str | None
    gate: str | None


class FlightRouteResponse(_Attrs):
    callsign: str
    #: Who supplied it, e.g. "AeroDataBox"; None when no source knew the flight.
    source: str | None
    origin: AirportInfo | None
    destination: AirportInfo | None
    flight_number: str | None
    airline: str | None
    aircraft_model: str | None
    registration: str | None
    status: str | None
    departure: LegInfo | None
    arrival: LegInfo | None
    #: False when no source with times is configured (no AeroDataBox key).
    times_available: bool
    error: str | None


class RouteLookup:
    """Asks each source in order (times first, then route-only) and caches the answer per
    callsign. A source that rate-limits is skipped until its wait is over."""

    def __init__(
        self,
        sources: list[RouteSource],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.sources = sources
        self.times_available = any(source.has_times for source in sources)
        self._now = clock
        self._cache: dict[str, tuple[float, FlightRoute | None]] = {}
        self._blocked: dict[str, float] = {}
        self._lock = threading.Lock()

    def get(self, callsign: str, icao24: str) -> FlightRouteResponse:
        callsign = callsign.strip().upper()
        with self._lock:
            hit = self._cache.get(callsign)
            now = self._now()
            if hit:
                ttl = ROUTE_TTL_S if hit[1] is not None else ROUTE_MISS_TTL_S
                if now - hit[0] <= ttl:
                    return self._response(callsign, hit[1], None)
        errors: list[str] = []
        found: FlightRoute | None = None
        for source in self.sources:
            if self._now() < self._blocked.get(source.source_label, 0.0):
                errors.append(f"{source.source_label} limit reached")
                continue
            try:
                found = source.route(callsign, icao24)
            except RateLimitedError as e:
                self._blocked[source.source_label] = self._now() + e.retry_after
                errors.append(str(e))
                continue
            except Exception as e:  # network or HTTP error: try the next source
                errors.append(f"{source.source_label}: {e}")
                continue
            if found is not None:
                break
        with self._lock:
            if found is not None or not errors:  # don't cache failures as "unknown"
                self._cache = {
                    k: v for k, v in self._cache.items() if now - v[0] <= ROUTE_MISS_TTL_S
                }
                self._cache[callsign] = (self._now(), found)
        return self._response(callsign, found, "; ".join(errors) or None)

    def _response(
        self, callsign: str, route: FlightRoute | None, error: str | None
    ) -> FlightRouteResponse:
        if route is None:
            return FlightRouteResponse(
                callsign=callsign,
                source=None,
                origin=None,
                destination=None,
                flight_number=None,
                airline=None,
                aircraft_model=None,
                registration=None,
                status=None,
                departure=None,
                arrival=None,
                times_available=self.times_available,
                error=error,
            )
        return FlightRouteResponse.model_validate(
            {**vars(route), "times_available": self.times_available, "error": error}
        )


def get_routes(request: Request) -> RouteLookup:
    return request.app.state.routes


RoutesDep = Annotated[RouteLookup, Depends(get_routes)]


@router.get("/route")
def get_flight_route(
    routes: RoutesDep,
    callsign: Annotated[str, Query(min_length=2, max_length=10, pattern=r"^[A-Za-z0-9 ]+$")],
    icao24: Annotated[str, Query(max_length=6)] = "",
) -> FlightRouteResponse:
    """Origin, destination and (with an AeroDataBox key) scheduled, estimated and actual
    takeoff and landing times of the flight `callsign`. Looked up on demand and cached;
    `source` is None when nobody knows the flight."""
    return routes.get(callsign, icao24)
