"""Open-Meteo forecasts and place search (https://open-meteo.com/en/docs). No key.

The free API is for non-commercial use only, under 10,000 calls a day; data is CC BY 4.0, so
it must be credited. Place names come from GeoNames.

Its "current" values are model estimates, not observations. Times are asked for as unix
seconds; daily times are local midnight. Bad requests answer 400 {"error": true, "reason"}.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime, tzinfo
from typing import Any

import httpx

from market_terminal.domain.weather import Conditions, Day, Hour, Place, Report

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
PLACES_URL = "https://geocoding-api.open-meteo.com/v1/search"
TIMEOUT_S = 15
FORECAST_DAYS = 15
MAX_PLACES = 8

# Our field -> their variable.
CURRENT = {
    "temperature": "temperature_2m",
    "feels_like": "apparent_temperature",
    "humidity": "relative_humidity_2m",
    "dew_point": "dew_point_2m",
    "pressure": "pressure_msl",
    "visibility": "visibility",
    "wind_speed": "wind_speed_10m",
    "wind_gust": "wind_gusts_10m",
    "wind_direction": "wind_direction_10m",
    "uv": "uv_index",
}
HOURLY = {
    "temperature": "temperature_2m",
    "feels_like": "apparent_temperature",
    "precip_chance": "precipitation_probability",
    "precip_mm": "precipitation",
    "wind_speed": "wind_speed_10m",
    "wind_gust": "wind_gusts_10m",
    "wind_direction": "wind_direction_10m",
    "uv": "uv_index",
}
DAILY = {
    "high": "temperature_2m_max",
    "low": "temperature_2m_min",
    "precip_chance": "precipitation_probability_max",
    "precip_mm": "precipitation_sum",
    "wind_gust": "wind_gusts_10m_max",
    "uv": "uv_index_max",
}

#: WMO weather codes, as Open-Meteo uses them.
CONDITIONS = {
    0: "Clear",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Freezing fog",
    51: "Light drizzle",
    53: "Drizzle",
    55: "Heavy drizzle",
    56: "Light freezing drizzle",
    57: "Freezing drizzle",
    61: "Light rain",
    63: "Rain",
    65: "Heavy rain",
    66: "Light freezing rain",
    67: "Freezing rain",
    71: "Light snow",
    73: "Snow",
    75: "Heavy snow",
    77: "Snow grains",
    80: "Light showers",
    81: "Showers",
    82: "Heavy showers",
    85: "Light snow showers",
    86: "Heavy snow showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Thunderstorm with heavy hail",
}


def _num(v: Any) -> float | None:
    if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v):
        return None
    return float(v)


def _when(v: Any) -> datetime | None:
    return datetime.fromtimestamp(v, UTC) if _num(v) else None


def _condition(code: Any) -> str | None:
    number = _num(code)
    return None if number is None else CONDITIONS.get(int(number))


def _rows(block: dict[str, list[Any]]) -> list[dict[str, Any]]:
    """Columns of equal length turned into rows."""
    return [
        {name: column[i] for name, column in block.items() if i < len(column)}
        for i in range(len(block.get("time", [])))
    ]


def _fields(row: dict[str, Any], names: dict[str, str]) -> dict[str, Any]:
    return {ours: _num(row.get(theirs)) for ours, theirs in names.items()}


def parse_forecast(payload: dict[str, Any], timezone: tzinfo) -> Report:
    now = payload.get("current") or {}
    current = None
    if time := _when(now.get("time")):
        values = _fields(now, CURRENT)
        metres = values["visibility"]
        values["visibility"] = None if metres is None else metres / 1000
        current = Conditions(time=time, condition=_condition(now.get("weather_code")), **values)
    hours = [
        Hour(
            time=datetime.fromtimestamp(r["time"], UTC),
            condition=_condition(r.get("weather_code")),
            **_fields(r, HOURLY),
        )
        for r in _rows(payload.get("hourly") or {})
    ]
    days = [
        Day(
            date=datetime.fromtimestamp(r["time"], timezone).date(),
            condition=_condition(r.get("weather_code")),
            sunrise=_when(r.get("sunrise")),
            sunset=_when(r.get("sunset")),
            **_fields(r, DAILY),
        )
        for r in _rows(payload.get("daily") or {})
    ]
    return Report(source=OpenMeteo.source_label, current=current, hours=hours, days=days)


def parse_places(payload: dict[str, Any]) -> list[Place]:
    return [
        Place(
            id=r["id"],
            name=r["name"],
            region=r.get("admin1"),
            country=r.get("country"),
            country_code=r.get("country_code") or "",
            lat=r["latitude"],
            lon=r["longitude"],
            timezone=r["timezone"],
            population=r.get("population"),
        )
        for r in payload.get("results") or []  # absent when nothing matches
        if r.get("timezone")
    ]


class OpenMeteo:
    source_label = "Open-Meteo"

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)

    def _get(self, url: str, params: dict[str, str | int | float]) -> dict[str, Any]:
        response = self._client.get(url, params=params)
        response.raise_for_status()
        return response.json()

    def report(self, lat: float, lon: float, timezone: tzinfo) -> Report:
        payload = self._get(
            FORECAST_URL,
            {
                "latitude": lat,
                "longitude": lon,
                "current": ",".join([*CURRENT.values(), "weather_code"]),
                "hourly": ",".join([*HOURLY.values(), "weather_code"]),
                "daily": ",".join([*DAILY.values(), "weather_code", "sunrise", "sunset"]),
                "timeformat": "unixtime",
                "timezone": str(timezone),
                "forecast_days": FORECAST_DAYS,
            },
        )
        return parse_forecast(payload, timezone)

    def places(self, query: str) -> list[Place]:
        def search(name: str) -> list[Place]:
            return parse_places(self._get(PLACES_URL, {"name": name, "count": MAX_PLACES}))

        found = search(query)
        words = query.split()
        if not found and len(words) > 1 and "," not in query:
            # "LONDON ONTARIO": a region or country only counts after a comma.
            found = search(f"{' '.join(words[:-1])}, {words[-1]}")
        return found
