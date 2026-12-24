"""Environment and Climate Change Canada open data (MSC GeoMet). Free, no key.

Radar: WMS at geo.weather.gc.ca/geomet. The North American composite comes as two layers,
the same echoes converted to a rain rate or a snowfall rate. GetCapabilities lists the times
that have an image as an ISO 8601 interval, about 3 hours in steps of 6 minutes:
    <Dimension name="time" ... nearestValue="0">2026-12-24T14:36:00Z/2026-12-24T17:36:00Z/PT6M
With nearestValue=0 only exactly those times can be asked for. WMS reports errors as XML,
sometimes with status 200, so the content type is checked.

City weather: api.weather.gc.ca collection `citypageweather-realtime` ("experimental"), about
840 sites, one GeoJSON feature each. Text and numbers are bilingual, and the level the
language sits at varies: `temperature.value.en` = 14.6, `condition.en` = "Light Rain",
hourly `uv.index.value.en` = 1 but daily `uv.index.en` = "1". `_leaf` reads them all.
Forecasts are half-day periods ("Friday", "Friday night"). They carry no chance of
precipitation, and their wind bearings are in tens of degrees, so neither is read. Some sites
stop updating without disappearing: callers must check the times.

Alerts: collection `weather-alerts`, one feature per alert and area, with polygons. Ended
alerts stay listed with status "ended".
"""

from __future__ import annotations

import math
import re
import threading
import xml.etree.ElementTree as ET
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import Any

import httpx

from market_terminal.domain.weather import Alert, Conditions, Day, Hour, RadarKind, Report

API_URL = "https://api.weather.gc.ca/collections"
CITY_URL = f"{API_URL}/citypageweather-realtime/items"
ALERTS_URL = f"{API_URL}/weather-alerts/items"
WMS_URL = "https://geo.weather.gc.ca/geomet"
SOURCE_LABEL = "Environment and Climate Change Canada"
RADAR_LAYERS: dict[RadarKind, str] = {"rain": "RADAR_1KM_RRAI", "snow": "RADAR_1KM_RSNO"}
TIMEOUT_S = 20
#: Requests running at once, however many tiles the map asks for: it's a shared public service.
MAX_CONCURRENT = 6
TILE_PX = 256
#: Half the width of the Web Mercator world, metres.
MERCATOR_M = 20037508.342789244
#: Guards against a malformed interval producing an endless list.
MAX_FRAMES = 500
#: A city site further than this doesn't describe the place.
MAX_SITE_KM = 50.0
KM_PER_DEGREE = 111.2
COMPASS = [
    "N",
    "NNE",
    "NE",
    "ENE",
    "E",
    "ESE",
    "SE",
    "SSE",
    "S",
    "SSW",
    "SW",
    "WSW",
    "W",
    "WNW",
    "NW",
    "NNW",
]
WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def _unix(iso: str) -> int:
    return int(datetime.fromisoformat(iso.strip()).timestamp())


def _step_seconds(duration: str) -> int:
    m = re.fullmatch(r"PT(?:(\d+)H)?(?:(\d+)M)?", duration.strip())
    seconds = int(m[1] or 0) * 3600 + int(m[2] or 0) * 60 if m else 0
    if seconds <= 0:
        raise ValueError(f"Unexpected radar time step {duration!r}")
    return seconds


def parse_times(dimension: str) -> list[int]:
    """Unix times in a WMS time dimension: `start/end/step` or a comma-separated list."""
    times: set[int] = set()
    for part in dimension.split(","):
        bits = part.strip().split("/")
        if len(bits) == 3:
            times.update(range(_unix(bits[0]), _unix(bits[1]) + 1, _step_seconds(bits[2])))
        elif bits != [""]:
            times.add(_unix(bits[0]))
    return sorted(times)[-MAX_FRAMES:]


def parse_radar_times(xml: bytes, layer: str) -> list[int]:
    """The times `layer` has images for, from a GetCapabilities document."""
    for node in ET.fromstring(xml).findall(".//{*}Layer"):
        if node.findtext("{*}Name") != layer:
            continue
        for dim in node.findall("{*}Dimension"):
            if dim.get("name") == "time" and dim.text:
                return parse_times(dim.text)
    raise ValueError(f"No times listed for radar layer {layer}")


def tile_bbox(z: int, x: int, y: int) -> str:
    """EPSG:3857 bounds of a map tile, as WMS wants them: minx,miny,maxx,maxy."""
    size = 2 * MERCATOR_M / 2**z
    left, top = -MERCATOR_M + x * size, MERCATOR_M - y * size
    return f"{left:.4f},{top - size:.4f},{left + size:.4f},{top:.4f}"


def _leaf(node: Any, *path: str) -> Any:
    """The value at `path`, looking through the `value` and `en` levels that wrap it."""
    for key in path:
        node = node.get(key) if isinstance(node, dict) else None
    while isinstance(node, dict):
        node = node.get("value", node.get("en"))
    return node


def _num(node: Any, *path: str) -> float | None:
    """A number, also when it comes as a string. None for words ("calm") and blanks."""
    v = _leaf(node, *path)
    if isinstance(v, bool) or not isinstance(v, int | float | str):
        return None
    try:
        number = float(v)
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def _text(node: Any, *path: str) -> str | None:
    v = _leaf(node, *path)
    return v.strip() or None if isinstance(v, str) else None


def _time(node: Any, *path: str) -> datetime | None:
    v = _text(node, *path)
    try:
        parsed = datetime.fromisoformat(v) if v else None
    except ValueError:
        return None
    return parsed if parsed is None or parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _compass(wind: Any) -> float | None:
    point = _text(wind, "direction")
    return COMPASS.index(point) * 22.5 if point in COMPASS else None


def _first(*values: float | None) -> float | None:
    return next((v for v in values if v is not None), None)


def _speed(wind: Any) -> float | None:
    return 0.0 if (_text(wind, "speed") or "").lower() == "calm" else _num(wind, "speed")


def parse_current(node: Any) -> Conditions | None:
    time = _time(node, "timestamp")
    if time is None:
        return None
    wind = node.get("wind")
    kpa = _num(node, "pressure")
    return Conditions(
        time=time,
        condition=_text(node, "condition"),
        temperature=_num(node, "temperature"),
        feels_like=_first(_num(node, "humidex"), _num(node, "windChill")),
        humidity=_num(node, "relativeHumidity"),
        dew_point=_num(node, "dewpoint"),
        pressure=None if kpa is None else round(kpa * 10, 1),
        visibility=_num(node, "visibility"),
        wind_speed=_speed(wind),
        wind_gust=_num(wind, "gust"),
        wind_direction=_first(_num(wind, "bearing"), _compass(wind)),
    )


def parse_hour(node: Any) -> Hour | None:
    time = _time(node, "timestamp")
    if time is None:
        return None
    wind = node.get("wind")
    return Hour(
        time=time,
        condition=_text(node, "condition"),
        temperature=_num(node, "temperature"),
        feels_like=_first(_num(node, "humidex"), _num(node, "windChill")),
        precip_chance=_num(node, "lop"),
        wind_speed=_speed(wind),
        wind_gust=_num(wind, "gust"),
        wind_direction=_compass(wind),
        uv=_num(node, "uv", "index"),
    )


def period_date(name: str, issued: date) -> tuple[date, bool] | None:
    """The date a forecast period is for and whether it's the night: "Friday night" is the
    first Friday on or after `issued`. None for names we don't know."""
    words = name.lower().split()
    if not words or words[0] not in WEEKDAYS:
        return None
    ahead = (WEEKDAYS.index(words[0]) - issued.weekday()) % 7
    return issued + timedelta(days=ahead), "night" in words


def parse_days(forecasts: list[Any], issued: date) -> list[Day]:
    """Half-day periods joined into days: the high from the day, the low from its night."""
    days: dict[date, dict[str, Any]] = {}
    for f in forecasts:
        when = period_date(_text(f, "period") or "", issued)
        if when is None:
            continue
        day, night = when
        if days and day < max(days):
            break  # a second week would wrap around onto the first
        fields = days.setdefault(day, {})
        temps = {}
        for t in (f.get("temperatures") or {}).get("temperature") or []:
            temps[_text(t, "class")] = _num(t)
        condition = _text(f, "abbreviatedForecast", "textSummary")
        if night:
            fields |= {"low": temps.get("low"), "night_summary": _text(f, "textSummary")}
            fields.setdefault("condition", condition)
        else:
            gusts = [_num(p, "gust") for p in (f.get("winds") or {}).get("periods") or []]
            fields |= {
                "high": temps.get("high"),
                "summary": _text(f, "textSummary"),
                "condition": condition,
                "uv": _num(f, "uv", "index"),
                "wind_gust": max((g for g in gusts if g), default=None),
            }
    return [Day(date=d, **fields) for d, fields in days.items()]


def distance_km(lat: float, lon: float, lat2: float, lon2: float) -> float:
    """Good to a fraction of a per cent over the short distances we compare."""
    x = (lon2 - lon) * math.cos(math.radians((lat + lat2) / 2))
    return math.hypot(x, lat2 - lat) * KM_PER_DEGREE


def parse_site(feature: Any, km: float, zone: Callable[[datetime], date]) -> Report:
    p = feature["properties"]
    issued = _time(p, "forecastGroup", "timestamp")
    hours = [
        parse_hour(h) for h in (p.get("hourlyForecastGroup") or {}).get("hourlyForecasts") or []
    ]
    forecasts = (p.get("forecastGroup") or {}).get("forecasts") or []
    return Report(
        source=SOURCE_LABEL,
        current=parse_current(p.get("currentConditions") or {}),
        hours=[h for h in hours if h],
        days=parse_days(forecasts, zone(issued)) if issued else [],
        issued=issued,
        site=_text(p, "name"),
        distance_km=round(km, 1),
    )


def _in_ring(lat: float, lon: float, ring: list[list[float]]) -> bool:
    inside = False
    for (x1, y1, *_), (x2, y2, *_) in zip(ring, ring[1:] + ring[:1], strict=True):
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def covers(geometry: Any, lat: float, lon: float) -> bool:
    """Whether a GeoJSON Polygon or MultiPolygon contains the point (holes excluded)."""
    if not geometry:
        return False
    shapes = geometry.get("coordinates") or []
    if geometry.get("type") == "Polygon":
        shapes = [shapes]
    return any(
        bool(rings)
        and _in_ring(lat, lon, rings[0])
        and not any(_in_ring(lat, lon, hole) for hole in rings[1:])
        for rings in shapes
    )


def parse_alerts(features: list[Any], lat: float, lon: float, now: datetime) -> list[Alert]:
    """Alerts in force at the point, once each even when several areas list them."""
    found: dict[tuple[str, str], Alert] = {}
    for f in features:
        p = f.get("properties") or {}
        expires = _time(p, "expiration_datetime")
        if (
            (p.get("status_en") or "").lower() == "ended"
            or (expires is not None and expires <= now)
            or not covers(f.get("geometry"), lat, lon)
        ):
            continue
        title = p.get("alert_name_en") or p.get("alert_short_name_en") or "Weather alert"
        text = (p.get("alert_text_en") or "").strip()
        found.setdefault(
            (title, text),
            Alert(
                title=title,
                kind=p.get("alert_type") or "alert",
                colour=p.get("risk_colour_en"),
                area=p.get("feature_name_en"),
                text=text,
                issued=_time(p, "publication_datetime"),
                expires=expires,
            ),
        )
    return list(found.values())


class EnvironmentCanada:
    source_label = SOURCE_LABEL
    country_code = "CA"

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)
        self._slots = threading.BoundedSemaphore(MAX_CONCURRENT)

    def _wms(self, request: str, params: dict[str, str | int]) -> httpx.Response:
        with self._slots:
            response = self._client.get(
                WMS_URL,
                params={"SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": request, **params},
            )
        response.raise_for_status()
        return response

    def _image(self, request: str, params: dict[str, str | int]) -> bytes:
        response = self._wms(request, {**params, "FORMAT": "image/png"})
        if not response.headers.get("content-type", "").startswith("image/png"):
            raise ValueError("The radar service answered with an error instead of an image")
        return response.content

    def frames(self, kind: RadarKind) -> list[int]:
        layer = RADAR_LAYERS[kind]
        return parse_radar_times(self._wms("GetCapabilities", {"LAYER": layer}).content, layer)

    def tile(self, kind: RadarKind, time: int, z: int, x: int, y: int) -> bytes:
        return self._image(
            "GetMap",
            {
                "LAYERS": RADAR_LAYERS[kind],
                "STYLES": "",
                "CRS": "EPSG:3857",
                "BBOX": tile_bbox(z, x, y),
                "WIDTH": TILE_PX,
                "HEIGHT": TILE_PX,
                "TRANSPARENT": "TRUE",
                "TIME": datetime.fromtimestamp(time, UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            },
        )

    def legend(self, kind: RadarKind) -> bytes:
        return self._image(
            "GetLegendGraphic", {"LAYER": RADAR_LAYERS[kind], "SLD_VERSION": "1.1.0"}
        )

    def _features(self, url: str, lat: float, lon: float, km: float) -> list[Any]:
        dlat = km / KM_PER_DEGREE
        dlon = dlat / max(math.cos(math.radians(lat)), 0.05)
        bbox = f"{lon - dlon:.4f},{lat - dlat:.4f},{lon + dlon:.4f},{lat + dlat:.4f}"
        with self._slots:
            response = self._client.get(url, params={"f": "json", "bbox": bbox, "limit": 200})
        response.raise_for_status()
        return response.json()["features"]

    def report(self, lat: float, lon: float, timezone: tzinfo) -> Report | None:
        def km(feature: Any) -> float:
            x, y, *_ = feature["geometry"]["coordinates"]
            return distance_km(lat, lon, y, x)

        sites = self._features(CITY_URL, lat, lon, MAX_SITE_KM)
        nearest = min(sites, key=km, default=None)
        if nearest is None or km(nearest) > MAX_SITE_KM:
            return None
        return parse_site(nearest, km(nearest), lambda t: t.astimezone(timezone).date())

    def alerts(self, lat: float, lon: float) -> list[Alert]:
        return parse_alerts(self._features(ALERTS_URL, lat, lon, 1.0), lat, lon, datetime.now(UTC))
