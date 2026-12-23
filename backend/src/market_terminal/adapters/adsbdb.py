"""adsbdb (https://www.adsbdb.com): free, keyless callsign -> route (airline, origin and
destination airports). No times. Used when AeroDataBox has no key or doesn't know a flight.

Response shape (GET /v0/callsign/ACA871):
    {"response": {"flightroute": {
        "callsign": "ACA871", "callsign_icao": "ACA871", "callsign_iata": "AC871",
        "airline": {"name": "Air Canada", "icao": "ACA", "iata": "AC", ...},
        "origin": {"name": ..., "municipality": ..., "country_name": ..., "iata_code": ...,
                   "icao_code": ..., "latitude": ..., "longitude": ...},
        "destination": {...}}}}
An unknown callsign is a 404 with {"response": "unknown callsign"}.
"""

from __future__ import annotations

from typing import Any

import httpx

from market_terminal.domain.models import Airport, FlightRoute
from market_terminal.domain.ports import RateLimitedError

API_URL = "https://api.adsbdb.com/v0"
TIMEOUT_S = 10


def _num(v: Any) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def _airport(raw: Any) -> Airport | None:
    if not isinstance(raw, dict) or not raw.get("name"):
        return None
    return Airport(
        icao=raw.get("icao_code") or None,
        iata=raw.get("iata_code") or None,
        name=str(raw["name"]),
        city=raw.get("municipality") or None,
        country=raw.get("country_name") or None,
        lat=_num(raw.get("latitude")),
        lon=_num(raw.get("longitude")),
    )


def _flight_number(iata: Any) -> str | None:
    """ "AC871" -> "AC 871", the way boards print it."""
    if not isinstance(iata, str) or len(iata) < 3:
        return None
    return f"{iata[:2]} {iata[2:]}"


def parse_route(payload: dict[str, Any], callsign: str) -> FlightRoute | None:
    response = payload.get("response")
    route = response.get("flightroute") if isinstance(response, dict) else None
    if not isinstance(route, dict):
        return None
    airline = route.get("airline")
    return FlightRoute(
        callsign=callsign,
        source=Adsbdb.source_label,
        origin=_airport(route.get("origin")),
        destination=_airport(route.get("destination")),
        flight_number=_flight_number(route.get("callsign_iata")),
        airline=airline.get("name") if isinstance(airline, dict) else None,
    )


class Adsbdb:
    source_label = "adsbdb"
    has_times = False

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)

    def route(self, callsign: str, icao24: str) -> FlightRoute | None:
        response = self._client.get(f"{API_URL}/callsign/{callsign}")
        if response.status_code == 404:
            return None
        if response.status_code == 429:
            raise RateLimitedError(60, "adsbdb rate limit")
        response.raise_for_status()
        return parse_route(response.json(), callsign)
