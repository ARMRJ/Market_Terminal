"""GET /api/flights with a fake flight source: box handling, caching and rate limits."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.api.flights import FlightFeed, fetch_box, normalize_bbox
from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import BBox, FlightSnapshot, FlightState
from market_terminal.domain.ports import RateLimitedError


def state(icao24: str, lon: float, lat: float) -> FlightState:
    return FlightState(
        icao24=icao24,
        callsign=icao24.upper(),
        origin_country="Canada",
        lon=lon,
        lat=lat,
        baro_altitude=10000.0,
        geo_altitude=None,
        on_ground=False,
        velocity=200.0,
        true_track=90.0,
        vertical_rate=0.0,
        squawk=None,
        time_position=100,
        last_contact=100,
        category=None,
    )


class FakeFlights:
    source_label = "Fake Sky"
    min_interval = 10.0

    def __init__(self) -> None:
        self.calls: list[BBox | None] = []
        self.error: Exception | None = None
        self.states_list = [state("montreal", -73.6, 45.5), state("paris", 2.35, 48.85)]

    def states(self, bbox: BBox | None) -> FlightSnapshot:
        self.calls.append(bbox)
        if self.error:
            raise self.error
        return FlightSnapshot(100 + len(self.calls), self.states_list, 400 - len(self.calls))


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def source() -> FakeFlights:
    return FakeFlights()


@pytest.fixture
def client(tmp_path: Path, source: FakeFlights) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    with TestClient(create_app(settings, providers={}, flight_source=source)) as test_client:
        yield test_client


def test_box_is_rounded_outward_and_clamped() -> None:
    assert normalize_bbox(45.2, -74.1, 46.7, -72.9) == BBox(45, -75, 47, -72)
    assert normalize_bbox(80, -10, 95, 10) == BBox(80, -10, 90, 10)


def test_box_scrolled_past_antimeridian_is_shifted() -> None:
    assert normalize_bbox(45, 286, 46, 287) == BBox(45, -74, 46, -73)


def test_box_crossing_antimeridian_or_whole_world_is_world() -> None:
    assert normalize_bbox(-10, 170, 10, 190) is None
    assert normalize_bbox(-90, -400, 90, 400) is None


def test_large_view_fetches_world() -> None:
    assert fetch_box(BBox(0, 0, 30, 30)) is None
    assert fetch_box(BBox(0, 0, 10, 10)) == BBox(0, 0, 10, 10)


def test_api_returns_flights_in_box(client: TestClient, source: FakeFlights) -> None:
    body = client.get(
        "/api/flights", params={"lamin": 45, "lomin": -75, "lamax": 46, "lomax": -73}
    ).json()
    assert [f["icao24"] for f in body["flights"]] == ["montreal"]
    assert body["credits_remaining"] == 399
    assert body["source"] == "Fake Sky" and body["min_interval"] == 10
    assert body["error"] is None and body["retry_after"] is None
    assert source.calls == [BBox(45, -75, 46, -73)]


def test_large_view_is_filtered_from_world_fetch(client: TestClient, source: FakeFlights) -> None:
    body = client.get(
        "/api/flights", params={"lamin": 30, "lomin": -90, "lamax": 60, "lomax": -60}
    ).json()
    assert source.calls == [None]
    assert [f["icao24"] for f in body["flights"]] == ["montreal"]


def test_cache_serves_repeat_requests_within_interval(source: FakeFlights) -> None:
    clock = Clock()
    feed = FlightFeed(source, clock=clock)
    box = BBox(45, -75, 46, -73)
    feed.get(box)
    clock.t += 5
    feed.get(box)
    assert len(source.calls) == 1
    clock.t += 6
    feed.get(box)
    assert len(source.calls) == 2


def test_fresh_world_answer_serves_small_boxes(source: FakeFlights) -> None:
    feed = FlightFeed(source, clock=Clock())
    feed.get(None)
    response = feed.get(BBox(48, 2, 49, 3))
    assert len(source.calls) == 1
    assert [f.icao24 for f in response.flights] == ["paris"]


def test_interval_setting_cannot_go_below_source(source: FakeFlights) -> None:
    assert FlightFeed(source, min_interval=2).min_interval == 10
    assert FlightFeed(source, min_interval=30).min_interval == 30


def test_rate_limit_serves_last_positions_and_stops_calling(source: FakeFlights) -> None:
    clock = Clock()
    feed = FlightFeed(source, clock=clock)
    box = BBox(45, -75, 46, -73)
    feed.get(box)
    clock.t += 20
    source.error = RateLimitedError(600, "limit")
    limited = feed.get(box)
    assert limited.retry_after == 600 and limited.error == "limit"
    assert [f.icao24 for f in limited.flights] == ["montreal"]
    clock.t += 100
    again = feed.get(box)
    assert len(source.calls) == 2  # no request while blocked
    assert again.retry_after == 500
    clock.t += 501
    source.error = None
    assert feed.get(box).error is None
    assert len(source.calls) == 3


def test_network_error_is_reported_not_raised(source: FakeFlights) -> None:
    source.error = OSError("down")
    response = FlightFeed(source, clock=Clock()).get(None)
    assert response.flights == [] and response.time is None
    assert response.error is not None and "down" in response.error


# -- routes -----------------------------------------------------------------------------

from market_terminal.api.flights import RouteLookup  # noqa: E402
from market_terminal.domain.models import (  # noqa: E402
    Airport,
    FlightRoute,
    LegTimes,
    LocalTime,
)

YUL = Airport("CYUL", "YUL", "Montreal Trudeau", "Montreal", "CA", 45.47, -73.74, None)


class FakeRoutes:
    def __init__(self, label: str, has_times: bool, answer: FlightRoute | None) -> None:
        self.source_label = label
        self.has_times = has_times
        self.answer = answer
        self.error: Exception | None = None
        self.calls: list[str] = []

    def route(self, callsign: str, icao24: str) -> FlightRoute | None:
        self.calls.append(callsign)
        if self.error:
            raise self.error
        return self.answer


def route(source: str, with_times: bool = False) -> FlightRoute:
    from datetime import UTC, datetime

    times = (
        LegTimes(runway=LocalTime(datetime(2026, 12, 22, 23, 31, tzinfo=UTC), "18:31-05:00"))
        if with_times
        else None
    )
    return FlightRoute("ACA871", source, YUL, None, "AC 871", departure=times)


def test_route_prefers_times_then_falls_back() -> None:
    timed = FakeRoutes("Timed", True, None)
    plain = FakeRoutes("Plain", False, route("Plain"))
    lookup = RouteLookup([timed, plain], clock=Clock())
    response = lookup.get("aca871", "c07c7b")
    assert response.source == "Plain" and response.times_available
    assert response.origin and response.origin.iata == "YUL"
    assert timed.calls == ["ACA871"] and plain.calls == ["ACA871"]


def test_route_is_cached_and_misses_too() -> None:
    clock = Clock()
    timed = FakeRoutes("Timed", True, route("Timed", with_times=True))
    lookup = RouteLookup([timed], clock=clock)
    first = lookup.get("ACA871", "")
    assert first.departure and first.departure.runway
    lookup.get("ACA871", "")
    assert len(timed.calls) == 1
    clock.t += 601
    lookup.get("ACA871", "")
    assert len(timed.calls) == 2
    timed.answer = None
    lookup.get("XXX1", "")
    lookup.get("XXX1", "")
    assert timed.calls.count("XXX1") == 1


def test_route_rate_limit_skips_source_and_errors_are_not_cached() -> None:
    clock = Clock()
    timed = FakeRoutes("Timed", True, None)
    timed.error = RateLimitedError(3600, "quota")
    plain = FakeRoutes("Plain", False, route("Plain"))
    lookup = RouteLookup([timed, plain], clock=clock)
    response = lookup.get("ACA871", "")
    assert response.source == "Plain" and response.error == "quota"
    lookup.get("WJA1", "")
    assert timed.calls == ["ACA871"]  # blocked, not asked again
    plain.error = OSError("down")
    failed = lookup.get("POE375", "")
    assert failed.source is None and failed.error and "down" in failed.error
    plain.error = None
    assert lookup.get("POE375", "").source == "Plain"  # the failure wasn't cached


def test_route_endpoint(tmp_path: Path, source: FakeFlights) -> None:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    plain = FakeRoutes("Plain", False, route("Plain"))
    app = create_app(settings, providers={}, flight_source=source, route_sources=[plain])
    with TestClient(app) as client:
        body = client.get("/api/flights/route", params={"callsign": "ACA871"}).json()
        assert body["flight_number"] == "AC 871" and body["times_available"] is False
        assert client.get("/api/flights/route", params={"callsign": "x/y"}).status_code == 422
