from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
import respx

from market_terminal.adapters.adsbdb import API_URL as ADSBDB_URL
from market_terminal.adapters.adsbdb import Adsbdb, parse_route
from market_terminal.adapters.aerodatabox import API_URL as ADB_URL
from market_terminal.adapters.aerodatabox import AeroDataBox, parse_flight, pick_leg
from market_terminal.domain.ports import RateLimitedError
from tests.conftest import FIXTURES

NOW = datetime(2026, 12, 23, 1, 0, tzinfo=UTC)


def legs() -> list[dict[str, Any]]:
    import json

    return json.loads((FIXTURES / "aerodatabox_callsign.json").read_text())


def test_adsbdb_parses_route() -> None:
    import json

    route = parse_route(json.loads((FIXTURES / "adsbdb_callsign.json").read_text()), "ACA871")
    assert route is not None
    assert route.source == "adsbdb" and route.flight_number == "AC 871"
    assert route.airline == "Air Canada"
    assert route.origin and route.origin.iata == "YUL" and route.origin.city == "Montreal"
    assert route.destination and route.destination.icao == "LFPG"
    assert route.destination.lat == 49.0128 and route.departure is None


@respx.mock
def test_adsbdb_unknown_callsign_is_none() -> None:
    respx.get(f"{ADSBDB_URL}/callsign/XXX1").mock(
        return_value=httpx.Response(404, json={"response": "unknown callsign"})
    )
    assert Adsbdb().route("XXX1", "") is None


def test_picks_the_leg_in_flight() -> None:
    leg = pick_leg(legs(), "c07c7b", NOW)
    assert leg is not None and leg["status"] == "EnRoute"


def test_without_active_leg_picks_latest_departed() -> None:
    data = legs()
    for leg in data:
        leg["status"] = "Unknown"
    leg = pick_leg(data, "c07c7b", NOW)
    assert leg is not None
    assert leg["departure"]["scheduledTime"]["utc"].startswith("2026-12-22")


def test_aerodatabox_parses_times_and_airports() -> None:
    route = parse_flight(legs()[1], "ACA871")
    assert route.flight_number == "AC 871" and route.status == "EnRoute"
    assert route.aircraft_model == "Boeing 777-300ER" and route.registration == "C-FIVQ"
    assert route.origin and route.origin.timezone == "America/Toronto"
    assert route.destination and route.destination.iata == "CDG"
    dep, arr = route.departure, route.arrival
    assert dep and dep.runway and dep.runway.utc == datetime(2026, 12, 22, 23, 31, tzinfo=UTC)
    assert dep.runway.local == "2026-12-22T18:31-05:00"
    assert dep.gate == "52" and dep.terminal == "A"
    assert arr and arr.runway is None and arr.predicted is not None
    assert arr.scheduled and arr.scheduled.local == "2026-12-23T07:10+01:00"


@respx.mock
def test_aerodatabox_request_sends_key_and_handles_no_match() -> None:
    route = respx.get(f"{ADB_URL}/flights/callsign/ACA871").mock(
        return_value=httpx.Response(200, json=legs())
    )
    found = AeroDataBox("secret", clock=lambda: NOW).route("ACA871", "c07c7b")
    assert found is not None and found.status == "EnRoute"
    assert route.calls.last.request.headers["X-RapidAPI-Key"] == "secret"
    respx.get(f"{ADB_URL}/flights/callsign/NONE1").mock(return_value=httpx.Response(204))
    assert AeroDataBox("secret").route("NONE1", "") is None


@respx.mock
def test_aerodatabox_quota_raises() -> None:
    respx.get(f"{ADB_URL}/flights/callsign/ACA871").mock(return_value=httpx.Response(429))
    with pytest.raises(RateLimitedError):
        AeroDataBox("secret").route("ACA871", "")
