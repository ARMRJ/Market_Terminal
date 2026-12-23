"""AeroDataBox through RapidAPI (https://rapidapi.com/aedbx-aedbx/api/aerodatabox): flight
status by ATC callsign, with scheduled, revised and actual (runway) departure and arrival
times, gates, aircraft and airports. Needs a RapidAPI key (`MT_AERODATABOX_KEY`); the free
tier allows a few hundred lookups a month, so callers cache and only look up on demand.

Response shape (GET /flights/callsign/ACA871): a list of legs, nearest date first:
    [{"number": "AC 871", "callSign": "ACA871", "status": "EnRoute",
      "airline": {"name": "Air Canada", "iata": "AC", "icao": "ACA"},
      "aircraft": {"reg": "C-FIVQ", "modeS": "C07C7B", "model": "Boeing 777-300ER"},
      "departure": {"airport": {"icao": "CYUL", "iata": "YUL", "name": "Montreal",
                                "shortName": "Trudeau", "municipalityName": "Montreal",
                                "countryCode": "CA", "timeZone": "America/Toronto",
                                "location": {"lat": 45.47, "lon": -73.74}},
                    "scheduledTime": {"utc": "2026-12-22 23:00Z",
                                      "local": "2026-12-22 18:00-05:00"},
                    "revisedTime": {...}, "runwayTime": {...}, "predictedTime": {...},
                    "terminal": "A", "gate": "52"},
      "arrival": {...same...}}]
No match is a 204 (or 404). Every field may be missing.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from market_terminal.domain.models import Airport, FlightRoute, LegTimes, LocalTime
from market_terminal.domain.ports import RateLimitedError

API_HOST = "aerodatabox.p.rapidapi.com"
API_URL = f"https://{API_HOST}"
TIMEOUT_S = 15
#: Statuses of a flight that is airborne or about to be.
ACTIVE = {"enroute", "departed", "approaching"}


def _num(v: Any) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def _dict(v: Any) -> dict[str, Any]:
    return v if isinstance(v, dict) else {}


def _str(v: Any) -> str | None:
    return v.strip() or None if isinstance(v, str) else None


def _time(raw: Any) -> LocalTime | None:
    """{"utc": "2026-12-22 23:00Z", "local": "2026-12-22 18:00-05:00"}"""
    if not isinstance(raw, dict) or not isinstance(raw.get("utc"), str):
        return None
    try:
        utc = datetime.fromisoformat(raw["utc"].replace(" ", "T"))
    except ValueError:
        return None
    utc = utc.replace(tzinfo=UTC) if utc.tzinfo is None else utc.astimezone(UTC)
    local = raw.get("local")
    return LocalTime(utc=utc, local=local.replace(" ", "T") if isinstance(local, str) else None)


def _airport(raw: Any) -> Airport | None:
    if not isinstance(raw, dict):
        return None
    name = _str(raw.get("name")) or _str(raw.get("shortName"))
    if not name:
        return None
    loc = _dict(raw.get("location"))
    return Airport(
        icao=_str(raw.get("icao")),
        iata=_str(raw.get("iata")),
        name=name,
        city=_str(raw.get("municipalityName")),
        country=_str(raw.get("countryCode")),
        lat=_num(loc.get("lat")),
        lon=_num(loc.get("lon")),
        timezone=_str(raw.get("timeZone")),
    )


def _leg(raw: Any) -> tuple[Airport | None, LegTimes | None]:
    if not isinstance(raw, dict):
        return None, None
    return _airport(raw.get("airport")), LegTimes(
        scheduled=_time(raw.get("scheduledTime")),
        revised=_time(raw.get("revisedTime")),
        runway=_time(raw.get("runwayTime")),
        predicted=_time(raw.get("predictedTime")),
        terminal=_str(raw.get("terminal")),
        gate=_str(raw.get("gate")),
    )


def _departure_utc(leg: dict[str, Any]) -> datetime | None:
    dep = _dict(leg.get("departure"))
    for key in ("runwayTime", "revisedTime", "scheduledTime"):
        t = _time(dep.get(key))
        if t:
            return t.utc
    return None


def pick_leg(legs: list[dict[str, Any]], icao24: str, now: datetime) -> dict[str, Any] | None:
    """The leg being flown now: of this aircraft if the source says which, airborne first,
    else the latest one that has departed (or is about to), else the first."""
    if not legs:
        return None
    mine = [
        leg
        for leg in legs
        if str(_dict(leg.get("aircraft")).get("modeS", "")).lower() == icao24.lower()
    ]
    legs = mine or legs
    active = [leg for leg in legs if str(leg.get("status", "")).lower() in ACTIVE]
    if active:
        return active[0]
    started = [
        (t, leg)
        for leg in legs
        if (t := _departure_utc(leg)) is not None and t <= now + timedelta(hours=1)
    ]
    if started:
        return max(started, key=lambda pair: pair[0])[1]
    return legs[0]


def parse_flight(leg: dict[str, Any], callsign: str) -> FlightRoute:
    origin, departure = _leg(leg.get("departure"))
    destination, arrival = _leg(leg.get("arrival"))
    airline = _dict(leg.get("airline"))
    aircraft = _dict(leg.get("aircraft"))
    return FlightRoute(
        callsign=callsign,
        source=AeroDataBox.source_label,
        origin=origin,
        destination=destination,
        flight_number=_str(leg.get("number")),
        airline=_str(airline.get("name")),
        aircraft_model=_str(aircraft.get("model")),
        registration=_str(aircraft.get("reg")),
        status=_str(leg.get("status")),
        departure=departure,
        arrival=arrival,
    )


class AeroDataBox:
    source_label = "AeroDataBox"
    has_times = True

    def __init__(
        self,
        api_key: str,
        client: httpx.Client | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)
        self._key = api_key
        self._now = clock

    def route(self, callsign: str, icao24: str) -> FlightRoute | None:
        response = self._client.get(
            f"{API_URL}/flights/callsign/{callsign}",
            params={"withAircraftImage": "false", "withLocation": "false"},
            headers={"X-RapidAPI-Key": self._key, "X-RapidAPI-Host": API_HOST},
        )
        if response.status_code in (204, 404):
            return None
        if response.status_code == 429:
            raw = response.headers.get("Retry-After", "")
            raise RateLimitedError(
                float(raw) if raw.isdigit() else 3600, "AeroDataBox quota reached"
            )
        response.raise_for_status()
        body = response.json()
        legs = [leg for leg in body if isinstance(leg, dict)] if isinstance(body, list) else []
        leg = pick_leg(legs, icao24, self._now())
        return parse_flight(leg, callsign) if leg else None
