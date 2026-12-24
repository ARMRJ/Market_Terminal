"""Weather sources, the rules for joining them, and /api/weather.

The fixtures follow the structure of real responses but are written by hand, not recorded.
"""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta, tzinfo
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from market_terminal.adapters.eccc import (
    ALERTS_URL,
    CITY_URL,
    EnvironmentCanada,
    covers,
    parse_alerts,
    period_date,
)
from market_terminal.adapters.open_meteo import (
    FORECAST_URL,
    PLACES_URL,
    OpenMeteo,
    parse_forecast,
    parse_places,
)
from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.weather import Alert, Conditions, Day, Hour, Place, Report
from market_terminal.weather import service as service_module
from market_terminal.weather.merge import merge
from market_terminal.weather.service import WeatherService
from tests.conftest import load_fixture

TORONTO = ZoneInfo("America/Toronto")
NOW = datetime(2026, 12, 24, 17, 40, tzinfo=UTC)
LAVAL = (45.55, -73.74)


# -- Environment Canada ------------------------------------------------------------------


@respx.mock
def test_eccc_reads_nearest_site() -> None:
    respx.get(CITY_URL).mock(return_value=httpx.Response(200, json=load_fixture("eccc_city.json")))
    report = EnvironmentCanada().report(45.56, -73.70, TORONTO)
    assert report is not None and report.site == "Laval"
    assert report.distance_km == pytest.approx(3.3, abs=0.3)
    now = report.current
    assert now is not None and now.condition == "Light Rain" and now.temperature == 14.6
    assert now.pressure == 1001.0  # kPa to hPa
    assert (now.wind_speed, now.wind_gust, now.wind_direction) == (49, 67, 158)
    assert now.visibility is None and now.uv is None


@respx.mock
def test_eccc_hours_read_every_nesting() -> None:
    respx.get(CITY_URL).mock(return_value=httpx.Response(200, json=load_fixture("eccc_city.json")))
    report = EnvironmentCanada().report(*LAVAL, TORONTO)
    assert report is not None
    first, later = report.hours
    assert (first.precip_chance, first.wind_direction, first.uv) == (100, 135, None)
    assert (later.feels_like, later.uv, later.precip_chance) == (-7, 1, 0)
    assert (later.wind_speed, later.wind_direction) == (0, None)  # "calm", variable


@respx.mock
def test_eccc_periods_become_days() -> None:
    respx.get(CITY_URL).mock(return_value=httpx.Response(200, json=load_fixture("eccc_city.json")))
    report = EnvironmentCanada().report(*LAVAL, TORONTO)
    assert report is not None
    thu, fri, sat = report.days
    assert (thu.date, thu.high, thu.low) == (date(2026, 12, 24), 16, -1)
    assert thu.condition == "Rain" and thu.wind_gust == 70
    assert thu.night_summary == "Rain or snow. Low -1."
    assert (fri.uv, fri.low) == (1, -12)
    assert (sat.date, sat.low, sat.precip_chance) == (date(2026, 12, 26), None, None)


@respx.mock
def test_eccc_no_site_nearby() -> None:
    respx.get(CITY_URL).mock(return_value=httpx.Response(200, json=load_fixture("eccc_city.json")))
    assert EnvironmentCanada().report(60.0, -100.0, TORONTO) is None


def test_period_dates() -> None:
    thursday = date(2026, 12, 24)
    assert period_date("Thursday night", thursday) == (thursday, True)
    assert period_date("Wednesday", thursday) == (date(2026, 12, 30), False)
    assert period_date("Someday", thursday) is None


SQUARE = [[-74, 45], [-73, 45], [-73, 46], [-74, 46], [-74, 45]]
HOLE = [[-73.8, 45.5], [-73.7, 45.5], [-73.7, 45.6], [-73.8, 45.6], [-73.8, 45.5]]


def test_polygons() -> None:
    assert covers({"type": "Polygon", "coordinates": [SQUARE]}, *LAVAL)
    assert not covers({"type": "Polygon", "coordinates": [SQUARE]}, 47, -73.5)
    assert not covers({"type": "Polygon", "coordinates": [SQUARE, HOLE]}, *LAVAL)
    assert covers({"type": "MultiPolygon", "coordinates": [[HOLE], [SQUARE]]}, *LAVAL)
    assert not covers(None, *LAVAL)


def alert_feature(**changes: Any) -> dict[str, Any]:
    properties = {
        "alert_name_en": "yellow warning - rainfall",
        "alert_type": "warning",
        "risk_colour_en": "yellow",
        "status_en": "active",
        "expiration_datetime": "2026-12-25T08:12:15.330Z",
        "feature_name_en": "Laval",
        "alert_text_en": "Rain.",
    }
    return {
        "geometry": {"type": "Polygon", "coordinates": [SQUARE]},
        "properties": properties | changes,
    }


def test_only_alerts_in_force_are_kept_once() -> None:
    features = [
        alert_feature(),
        alert_feature(feature_name_en="Montréal"),  # same alert, second area
        alert_feature(alert_name_en="over", status_en="ended"),
        alert_feature(alert_name_en="old", expiration_datetime="2026-12-24T17:00:00Z"),
    ]
    (alert,) = parse_alerts(features, *LAVAL, NOW)
    assert alert.kind == "warning" and alert.colour == "yellow" and alert.area == "Laval"


# -- Open-Meteo --------------------------------------------------------------------------


def test_open_meteo_forecast() -> None:
    report = parse_forecast(load_fixture("open_meteo_forecast.json"), TORONTO)
    assert report.current is not None and report.current.visibility == 3.4  # m to km
    assert report.current.condition == "Rain"
    assert report.hours[2].temperature is None and report.hours[2].precip_chance == 96
    assert [d.date for d in report.days] == [date(2026, 12, 24), date(2026, 12, 25)]
    assert report.days[0].sunrise == datetime.fromtimestamp(1798115568, UTC)


@respx.mock
def test_open_meteo_request() -> None:
    route = respx.get(FORECAST_URL).mock(
        return_value=httpx.Response(200, json=load_fixture("open_meteo_forecast.json"))
    )
    OpenMeteo().report(*LAVAL, TORONTO)
    params = route.calls.last.request.url.params
    assert params["timezone"] == "America/Toronto" and params["timeformat"] == "unixtime"


@respx.mock
def test_place_search_retries_with_a_comma() -> None:
    route = respx.get(PLACES_URL).mock(
        side_effect=[
            httpx.Response(200, json={"generationtime_ms": 1}),
            httpx.Response(200, json=load_fixture("open_meteo_places.json")),
        ]
    )
    places = OpenMeteo().places("LONDON ONTARIO")
    assert route.calls.last.request.url.params["name"] == "LONDON, ONTARIO"
    assert [p.country_code for p in places] == ["GB", "CA"]


def test_no_places() -> None:
    assert parse_places({"generationtime_ms": 1}) == []


# -- joining them ------------------------------------------------------------------------


def official(**changes: Any) -> Report:
    values: dict[str, Any] = {
        "source": "EC",
        "current": Conditions(NOW - timedelta(minutes=40), "Light Rain", 14.6),
        "hours": [Hour(NOW.replace(minute=0), "Rain", 16, precip_chance=0)],
        "days": [Day(date(2026, 12, 24), "Rain", high=16)],
        "issued": NOW - timedelta(hours=1),
    }
    return Report(**(values | changes))


def model() -> Report:
    start = NOW.replace(hour=5, minute=0)
    return Report(
        source="OM",
        current=Conditions(NOW, "Rain", 13.0, uv=0.3),
        hours=[Hour(start + timedelta(hours=i), "Snow", 1.0, precip_chance=80) for i in range(96)],
        days=[Day(date(2026, 12, 24) + timedelta(days=i), high=1, low=0) for i in range(15)],
    )


def test_official_values_win_and_gaps_are_filled() -> None:
    m = merge(official(), model(), NOW, TORONTO)
    assert m.current is not None and m.current.source == "EC"
    assert (m.current.row.temperature, m.current.row.uv) == (14.6, 0.3)
    assert m.current.filled == ["uv"]
    first = m.hours[0]
    assert (first.source, first.row.temperature, first.row.precip_chance) == ("EC", 16, 0)
    assert first.filled == []  # a zero is a value, not a gap
    assert (m.days[0].row.high, m.days[0].row.low, m.days[0].filled) == (16, 0, ["low"])


def test_model_continues_past_the_official_forecast() -> None:
    m = merge(official(), model(), NOW, TORONTO)
    assert (len(m.hours), len(m.days)) == (48, 14)
    assert {h.source for h in m.hours[1:]} == {"OM"} and m.days[13].source == "OM"
    assert m.hours[0].row.time == NOW.replace(minute=0)


def test_stale_observation_falls_back() -> None:
    old = Conditions(NOW - timedelta(hours=4), "Sunny", 20)
    m = merge(official(current=old), model(), NOW, TORONTO)
    assert m.current is not None and m.current.source == "OM"
    assert m.current.row.temperature == 13 and "observation" in m.notes[0]
    assert m.hours[0].source == "EC"  # the forecast is still good


def test_stale_forecast_falls_back() -> None:
    m = merge(official(issued=NOW - timedelta(days=15)), model(), NOW, TORONTO)
    assert {h.source for h in m.hours} | {d.source for d in m.days} == {"OM"}
    assert m.current is not None and m.current.source == "EC"
    assert len(m.notes) == 1 and "forecast" in m.notes[0]


def test_one_source_alone_or_none() -> None:
    alone = merge(official(), None, NOW, TORONTO)
    assert alone.current is not None and alone.current.filled == []
    assert len(alone.hours) == 1 and len(alone.days) == 1
    abroad = merge(None, model(), NOW, TORONTO)
    assert abroad.current is not None and abroad.current.source == "OM" and abroad.notes == []
    nothing = merge(None, None, NOW, TORONTO)
    assert nothing.current is None and nothing.hours == [] and nothing.days == []


def test_today_is_the_places_own_date() -> None:
    late = datetime(2026, 12, 25, 2, 0, tzinfo=UTC)  # still the 24th in Toronto
    assert merge(None, model(), late, TORONTO).days[0].row.date == date(2026, 12, 24)


# -- service and API ---------------------------------------------------------------------


class FakeOfficial:
    source_label = "EC"
    country_code = "CA"

    def __init__(self) -> None:
        self.calls = 0
        self.error: Exception | None = None

    def report(self, lat: float, lon: float, timezone: tzinfo) -> Report | None:
        self.calls += 1
        if self.error:
            raise self.error
        return official(site="Laval", distance_km=3.0)

    def alerts(self, lat: float, lon: float) -> list[Alert]:
        if self.error:
            raise self.error
        return [Alert("Rainfall", "warning", "yellow", "Laval", "Rain.", None, None)]


class FakeWorld:
    source_label = "OM"

    def __init__(self) -> None:
        self.calls = 0
        self.error: Exception | None = None

    def report(self, lat: float, lon: float, timezone: tzinfo) -> Report:
        self.calls += 1
        if self.error:
            raise self.error
        return model()

    def places(self, query: str) -> list[Place]:
        if self.error:
            raise self.error
        return [Place(1, "Laval", "Quebec", "Canada", "CA", *LAVAL, "America/Toronto")]


class Clock:
    t = 0.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def service(clock: Clock) -> Iterator[WeatherService]:
    s = WeatherService(FakeOfficial(), FakeWorld(), clock, lambda: NOW)
    yield s
    s.close()


def test_answers_are_cached(service: WeatherService, clock: Clock) -> None:
    for _ in range(3):
        service.weather(*LAVAL, "CA", TORONTO)
    assert isinstance(service.world, FakeWorld) and service.world.calls == 1
    clock.t += service_module.REPORT_TTL_S
    service.weather(*LAVAL, "CA", TORONTO)
    assert service.world.calls == 2


def test_failure_serves_last_answer_and_says_so(service: WeatherService, clock: Clock) -> None:
    service.weather(*LAVAL, "CA", TORONTO)
    service.official.error = service.world.error = RuntimeError("down")  # type: ignore[attr-defined]
    clock.t += service_module.REPORT_TTL_S
    w = service.weather(*LAVAL, "CA", TORONTO)
    assert w.merged.current is not None and w.fetched_at == NOW
    assert w.errors == ["Could not reach EC", "Could not reach OM"]
    assert w.alerts and w.alerts_error == "Could not reach EC"


def test_one_source_down_from_the_start(service: WeatherService) -> None:
    service.official.error = RuntimeError("down")  # type: ignore[attr-defined]
    w = service.weather(*LAVAL, "CA", TORONTO)
    assert w.merged.current is not None and w.merged.current.source == "OM"
    assert w.alerts == [] and w.alerts_at is None and w.alerts_error  # unknown, not "none"


def test_official_source_is_not_asked_abroad(service: WeatherService) -> None:
    w = service.weather(42.33, -83.05, "US", ZoneInfo("America/Detroit"))
    assert isinstance(service.official, FakeOfficial) and service.official.calls == 0
    assert w.alerts is None and w.official is None


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    app = create_app(
        settings, providers={}, official_weather=FakeOfficial(), global_weather=FakeWorld()
    )
    with TestClient(app) as c:
        yield c


def test_api(client: TestClient) -> None:
    (place,) = client.get("/api/weather/places", params={"q": "laval"}).json()["places"]
    query = {
        "lat": place["lat"],
        "lon": place["lon"],
        "timezone": place["timezone"],
        "country": place["country_code"],
    }
    body = client.get("/api/weather", params=query).json()
    assert body["official_source"] == "EC" and body["fallback_source"] == "OM"
    assert body["site"] == "Laval" and body["alerts"]["covered"]
    assert body["alerts"]["alerts"][0]["colour"] == "yellow"
    abroad = client.get("/api/weather", params=query | {"country": "GB"}).json()
    assert not abroad["alerts"]["covered"] and abroad["site"] is None


@pytest.mark.parametrize("zone", ["Mars/Base", "../../etc/passwd", ""])
def test_api_rejects_bad_time_zones(client: TestClient, zone: str) -> None:
    params = {"lat": 45, "lon": -73, "timezone": zone}
    assert client.get("/api/weather", params=params).status_code == 422


@respx.mock
def test_alert_request_failure_raises() -> None:
    respx.get(ALERTS_URL).mock(return_value=httpx.Response(503))
    with pytest.raises(httpx.HTTPStatusError):
        EnvironmentCanada().alerts(*LAVAL)
