"""Weather: places and forecasts for WX, radar frames and tiles for FLY.

Not stored, like flights (docs/adr/0005, 0007): answers pass through short caches. Tiles are
proxied so the page only ever talks to our API.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from datetime import date, datetime
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict

from market_terminal.domain.weather import RadarKind, RadarSource
from market_terminal.weather.merge import Sourced
from market_terminal.weather.service import WeatherService

router = APIRouter(prefix="/weather", tags=["weather"])
log = logging.getLogger(__name__)

#: A new radar image appears every 6 minutes.
FRAMES_TTL_S = 120.0
#: After a failure, wait this long before asking again.
FRAMES_RETRY_S = 30.0
#: Tiles kept in memory: an hour of frames for a couple of views (a few KB each).
MAX_TILES = 600
#: The composite has 1 km pixels; deeper zooms would only enlarge them. The map does that.
MAX_ZOOM = 8


class RadarFrames(BaseModel):
    kind: RadarKind
    #: Unix seconds of each image, oldest first. Empty if none were ever fetched.
    frames: list[int]
    #: Deepest zoom level tiles are served for.
    max_zoom: int
    source: str
    #: Why the list is missing or older than it should be.
    error: str | None


class RadarFeed:
    """Caches the frame list, tiles and legends of a radar source."""

    def __init__(self, source: RadarSource, clock: Callable[[], float] = time.monotonic) -> None:
        self.source = source
        self._now = clock
        self._frames: dict[RadarKind, list[int]] = {}
        self._errors: dict[RadarKind, str | None] = {}
        self._next: dict[RadarKind, float] = {}
        self._tiles: OrderedDict[tuple[RadarKind, int, int, int, int], bytes] = OrderedDict()
        self._legends: dict[RadarKind, bytes] = {}
        self._frames_lock = threading.Lock()
        self._tiles_lock = threading.Lock()

    def frames(self, kind: RadarKind) -> RadarFrames:
        with self._frames_lock:
            if self._now() >= self._next.get(kind, float("-inf")):
                try:
                    self._frames[kind] = self.source.frames(kind)
                    self._errors[kind] = None
                    ttl = FRAMES_TTL_S
                except Exception as e:  # keep the frames we had
                    log.warning("Radar frames failed: %s", e)
                    self._errors[kind] = f"Could not load radar from {self.source.source_label}"
                    ttl = FRAMES_RETRY_S
                self._next[kind] = self._now() + ttl
            return RadarFrames(
                kind=kind,
                frames=self._frames.get(kind, []),
                max_zoom=MAX_ZOOM,
                source=self.source.source_label,
                error=self._errors.get(kind),
            )

    def tile(self, kind: RadarKind, frame: int, z: int, x: int, y: int) -> bytes | None:
        """A tile, or None if there's no such frame or tile."""
        if not (0 <= z <= MAX_ZOOM and 0 <= x < 2**z and 0 <= y < 2**z):
            return None
        key = (kind, frame, z, x, y)
        with self._tiles_lock:
            if key in self._tiles:
                self._tiles.move_to_end(key)
                return self._tiles[key]
        if frame not in self.frames(kind).frames:
            return None
        png = self.source.tile(kind, frame, z, x, y)  # not under the lock: tiles load in parallel
        with self._tiles_lock:
            self._tiles[key] = png
            while len(self._tiles) > MAX_TILES:
                self._tiles.popitem(last=False)
        return png

    def legend(self, kind: RadarKind) -> bytes:
        if kind not in self._legends:
            self._legends[kind] = self.source.legend(kind)
        return self._legends[kind]


def get_radar(request: Request) -> RadarFeed:
    return request.app.state.radar


RadarDep = Annotated[RadarFeed, Depends(get_radar)]


class PngResponse(Response):
    media_type = "image/png"


def _png(content: bytes) -> PngResponse:
    # An image for a given time never changes.
    return PngResponse(content, headers={"Cache-Control": "private, max-age=3600"})


@router.get("/radar/{kind}")
def get_radar_frames(radar: RadarDep, kind: RadarKind) -> RadarFrames:
    """Times with a radar image, about the last 3 hours in steps of 6 minutes."""
    return radar.frames(kind)


@router.get("/radar/{kind}/legend.png", response_class=PngResponse)
def get_radar_legend(radar: RadarDep, kind: RadarKind) -> PngResponse:
    """The radar colour scale."""
    try:
        return _png(radar.legend(kind))
    except Exception as e:
        raise HTTPException(502, "Could not load the radar legend") from e


@router.get("/radar/{kind}/{frame}/{z}/{x}/{y}.png", response_class=PngResponse)
def get_radar_tile(
    radar: RadarDep, kind: RadarKind, frame: int, z: int, x: int, y: int
) -> PngResponse:
    """A 256 px Web Mercator tile of the image at `frame` (a time from `/radar/{kind}`)."""
    try:
        png = radar.tile(kind, frame, z, x, y)
    except Exception as e:
        log.warning("Radar tile failed: %s", e)
        raise HTTPException(502, "Could not load a radar tile") from e
    if png is None:
        raise HTTPException(404, "No such radar tile")
    return _png(png)


# -- places and forecasts (WX) -----------------------------------------------------------


class _Attrs(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class PlaceInfo(_Attrs):
    id: int
    name: str
    region: str | None
    country: str | None
    country_code: str
    lat: float
    lon: float
    timezone: str


class PlacesResponse(BaseModel):
    places: list[PlaceInfo]
    error: str | None


class _Row(BaseModel):
    """Celsius, km/h, hPa, km, mm, per cent, degrees the wind blows from."""

    #: Who supplied the row.
    source: str
    #: Fields that came from the fallback source instead, because `source` has none.
    filled: list[str]


class CurrentWeather(_Row):
    time: datetime
    condition: str | None
    temperature: float | None
    feels_like: float | None
    humidity: float | None
    dew_point: float | None
    pressure: float | None
    visibility: float | None
    wind_speed: float | None
    wind_gust: float | None
    wind_direction: float | None
    uv: float | None


class HourWeather(_Row):
    time: datetime
    condition: str | None
    temperature: float | None
    feels_like: float | None
    precip_chance: float | None
    precip_mm: float | None
    wind_speed: float | None
    wind_gust: float | None
    wind_direction: float | None
    uv: float | None


class DayWeather(_Row):
    date: date
    condition: str | None
    summary: str | None
    night_summary: str | None
    high: float | None
    low: float | None
    precip_chance: float | None
    precip_mm: float | None
    wind_gust: float | None
    uv: float | None
    sunrise: datetime | None
    sunset: datetime | None


class AlertInfo(_Attrs):
    title: str
    kind: str
    colour: str | None
    area: str | None
    text: str
    issued: datetime | None
    expires: datetime | None


class AlertsInfo(BaseModel):
    #: False where no alert source covers the country: no alerts listed doesn't mean none.
    covered: bool
    alerts: list[AlertInfo]
    #: When they were last read. None if never.
    fetched_at: datetime | None
    #: Set when the latest attempt failed: the list may be out of date.
    error: str | None


class WeatherResponse(BaseModel):
    current: CurrentWeather | None
    hours: list[HourWeather]
    days: list[DayWeather]
    alerts: AlertsInfo
    official_source: str
    fallback_source: str
    #: The official site used, and its distance from the place.
    site: str | None
    site_distance_km: float | None
    #: When the official forecast was issued.
    issued: datetime | None
    #: When the oldest of the answers used was fetched.
    fetched_at: datetime | None
    #: Official data left out for being too old, and sources that couldn't be reached.
    notes: list[str]
    errors: list[str]


def _row[M: _Row](model: type[M], item: Sourced) -> M:
    return model(**vars(item.row), source=item.source, filled=item.filled)


def get_weather_service(request: Request) -> WeatherService:
    return request.app.state.weather


WeatherDep = Annotated[WeatherService, Depends(get_weather_service)]


@router.get("/places")
def find_places(
    service: WeatherDep, q: Annotated[str, Query(min_length=2, max_length=80)]
) -> PlacesResponse:
    """Places by name, best match first: "Montreal", "London, Ontario"."""
    places, error = service.places(q)
    return PlacesResponse(places=[PlaceInfo.model_validate(p) for p in places], error=error)


@router.get("")
def get_weather(
    service: WeatherDep,
    lat: Annotated[float, Query(ge=-90, le=90)],
    lon: Annotated[float, Query(ge=-180, le=180)],
    timezone: Annotated[str, Query(max_length=64)],
    country: Annotated[str, Query(max_length=2)] = "",
) -> WeatherResponse:
    """Current weather, 48 hours, 14 days and alerts at a point. In Canada, Environment
    Canada's nearest site with Open-Meteo filling the gaps; elsewhere Open-Meteo alone."""
    try:
        zone = ZoneInfo(timezone)
    except (ValueError, OSError, KeyError) as e:
        raise HTTPException(422, "Unknown time zone") from e
    w = service.weather(lat, lon, country, zone)
    m = w.merged
    return WeatherResponse(
        current=_row(CurrentWeather, m.current) if m.current else None,
        hours=[_row(HourWeather, h) for h in m.hours],
        days=[_row(DayWeather, d) for d in m.days],
        alerts=AlertsInfo(
            covered=w.alerts is not None,
            alerts=[AlertInfo.model_validate(a) for a in w.alerts or []],
            fetched_at=w.alerts_at,
            error=w.alerts_error,
        ),
        official_source=service.official.source_label,
        fallback_source=service.world.source_label,
        site=w.official.site if w.official else None,
        site_distance_km=w.official.distance_km if w.official else None,
        issued=w.official.issued if w.official else None,
        fetched_at=w.fetched_at,
        notes=m.notes,
        errors=w.errors,
    )
