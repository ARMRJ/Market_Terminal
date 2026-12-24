"""Weather models and the interfaces weather sources implement (docs/adr/0008)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, tzinfo
from typing import Literal, Protocol

#: The radar composite converted to a rain rate (mm/h) or a snowfall rate (cm/h).
RadarKind = Literal["rain", "snow"]


class RadarSource(Protocol):
    """Radar images by time (Environment Canada, ...)."""

    #: Shown to the user, e.g. "Environment and Climate Change Canada".
    source_label: str

    def frames(self, kind: RadarKind) -> list[int]:
        """Times with an image, unix seconds, oldest first."""
        ...

    def tile(self, kind: RadarKind, time: int, z: int, x: int, y: int) -> bytes:
        """A 256 px Web Mercator PNG tile of the frame at `time`."""
        ...

    def legend(self, kind: RadarKind) -> bytes:
        """The colour scale, PNG."""
        ...


@dataclass(frozen=True)
class Place:
    #: The gazetteer's id, stable between searches.
    id: int
    name: str
    #: Province, state or region.
    region: str | None
    country: str | None
    #: ISO 3166-1 alpha-2, e.g. "CA".
    country_code: str
    lat: float
    lon: float
    #: IANA name, e.g. "America/Toronto".
    timezone: str
    population: int | None = None


# Units everywhere: Celsius, km/h, hPa, km, mm, per cent, degrees the wind blows from.


@dataclass(frozen=True)
class Conditions:
    time: datetime
    condition: str | None = None
    temperature: float | None = None
    #: Humidex, wind chill or apparent temperature, whichever the source gives.
    feels_like: float | None = None
    humidity: float | None = None
    dew_point: float | None = None
    pressure: float | None = None
    visibility: float | None = None
    wind_speed: float | None = None
    wind_gust: float | None = None
    wind_direction: float | None = None
    uv: float | None = None


@dataclass(frozen=True)
class Hour:
    time: datetime
    condition: str | None = None
    temperature: float | None = None
    feels_like: float | None = None
    precip_chance: float | None = None
    precip_mm: float | None = None
    wind_speed: float | None = None
    wind_gust: float | None = None
    wind_direction: float | None = None
    uv: float | None = None


@dataclass(frozen=True)
class Day:
    date: date
    condition: str | None = None
    #: The forecaster's own words for the day and the following night, when there are any.
    summary: str | None = None
    night_summary: str | None = None
    high: float | None = None
    low: float | None = None
    precip_chance: float | None = None
    precip_mm: float | None = None
    wind_gust: float | None = None
    uv: float | None = None
    sunrise: datetime | None = None
    sunset: datetime | None = None


@dataclass(frozen=True)
class Report:
    """One source's weather for a point."""

    source: str
    current: Conditions | None = None
    hours: list[Hour] = field(default_factory=list)
    days: list[Day] = field(default_factory=list)
    #: When the forecast was issued, if the source says.
    issued: datetime | None = None
    #: The station or city site it's for, and how far that is from the point.
    site: str | None = None
    distance_km: float | None = None


@dataclass(frozen=True)
class Alert:
    title: str
    #: warning, watch, advisory, statement...
    kind: str
    #: The source's severity colour ("yellow", "orange", "red"), if given.
    colour: str | None
    area: str | None
    text: str
    issued: datetime | None
    expires: datetime | None


class OfficialWeather(Protocol):
    """A national weather service: observations, forecasts and alerts for its country."""

    source_label: str
    #: ISO code of the country it covers.
    country_code: str

    def report(self, lat: float, lon: float, timezone: tzinfo) -> Report | None:
        """The nearest site's weather, or None if there's no site nearby."""
        ...

    def alerts(self, lat: float, lon: float) -> list[Alert]:
        """Alerts in force at the point."""
        ...


class GlobalWeather(Protocol):
    """Model forecasts for anywhere, and place search."""

    source_label: str

    def report(self, lat: float, lon: float, timezone: tzinfo) -> Report:
        """The weather at the point; days are calendar days in `timezone`."""
        ...

    def places(self, query: str) -> list[Place]:
        """Places matching `query`, best first."""
        ...
