"""OpenSky Network live aircraft states (https://openskynetwork.github.io/opensky-api/rest.html).

Free. Anonymous use gets about 400 credits a day and 10 s data resolution; a free account's
API client (OAuth2 client credentials) gets about 4000 credits and 5 s. A request costs
1-4 credits by the area asked for: up to 25 square degrees 1, up to 100 2, up to 400 3,
more (or the whole world) 4. Remaining credits come back in `X-Rate-Limit-Remaining`; a 429
carries `X-Rate-Limit-Retry-After-Seconds`.

Response shape (states/all, extended=1):
    {"time": 1766400000,
     "states": [[icao24, callsign, origin_country, time_position, last_contact, longitude,
                 latitude, baro_altitude, on_ground, velocity, true_track, vertical_rate,
                 sensors, geo_altitude, squawk, spi, position_source, category], ...]}
`states` is null when nothing is in the box. Callsigns are padded with spaces.
"""

from __future__ import annotations

import threading
import time
from typing import Any

import httpx

from market_terminal.domain.models import BBox, FlightSnapshot, FlightState
from market_terminal.domain.ports import RateLimitedError

API_URL = "https://opensky-network.org/api"
TOKEN_URL = (
    "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
)
TIMEOUT_S = 20
#: Renew the OAuth token this long before it expires.
TOKEN_MARGIN_S = 60
#: Wait this long after a 429 that doesn't say how long.
DEFAULT_RETRY_S = 60.0


def _float(v: Any) -> float | None:
    return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def _int(v: Any) -> int | None:
    return int(v) if isinstance(v, int | float) and not isinstance(v, bool) else None


def parse_state(row: list[Any]) -> FlightState | None:
    """One state vector, or None if it has no position."""
    if len(row) < 17:
        return None
    lon, lat = _float(row[5]), _float(row[6])
    if lon is None or lat is None:
        return None
    return FlightState(
        icao24=str(row[0]),
        callsign=(row[1] or "").strip(),
        origin_country=row[2] or "",
        lon=lon,
        lat=lat,
        baro_altitude=_float(row[7]),
        geo_altitude=_float(row[13]),
        on_ground=bool(row[8]),
        velocity=_float(row[9]),
        true_track=_float(row[10]),
        vertical_rate=_float(row[11]),
        squawk=row[14] or None,
        time_position=_int(row[3]),
        last_contact=_int(row[4]) or 0,
        category=_int(row[17]) if len(row) > 17 else None,
    )


def parse_states(payload: dict[str, Any], credits_remaining: int | None = None) -> FlightSnapshot:
    rows = payload.get("states") or []
    states = [s for s in (parse_state(r) for r in rows) if s is not None]
    return FlightSnapshot(
        time=int(payload.get("time") or time.time()),
        states=states,
        credits_remaining=credits_remaining,
    )


class OpenSky:
    source_label = "OpenSky Network"

    def __init__(
        self,
        client_id: str = "",
        client_secret: str = "",
        client: httpx.Client | None = None,
    ) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)
        self._client_id = client_id
        self._client_secret = client_secret
        self._token: str | None = None
        self._token_expires = 0.0
        self._lock = threading.Lock()

    @property
    def authenticated(self) -> bool:
        return bool(self._client_id and self._client_secret)

    @property
    def min_interval(self) -> float:
        return 5.0 if self.authenticated else 10.0

    def _bearer(self) -> dict[str, str]:
        if not self.authenticated:
            return {}
        with self._lock:
            if self._token is None or time.monotonic() >= self._token_expires:
                response = self._client.post(
                    TOKEN_URL,
                    data={
                        "grant_type": "client_credentials",
                        "client_id": self._client_id,
                        "client_secret": self._client_secret,
                    },
                )
                response.raise_for_status()
                body = response.json()
                self._token = str(body["access_token"])
                lifetime = float(body.get("expires_in", 1800))
                self._token_expires = time.monotonic() + max(lifetime - TOKEN_MARGIN_S, 0)
            return {"Authorization": f"Bearer {self._token}"}

    def states(self, bbox: BBox | None) -> FlightSnapshot:
        params: dict[str, str | float] = {"extended": 1}
        if bbox is not None:
            params |= {
                "lamin": bbox.lat_min,
                "lomin": bbox.lon_min,
                "lamax": bbox.lat_max,
                "lomax": bbox.lon_max,
            }
        response = self._client.get(f"{API_URL}/states/all", params=params, headers=self._bearer())
        if response.status_code == 401 and self.authenticated:
            self._token = None  # revoked or expired early: one retry with a fresh token
            response = self._client.get(
                f"{API_URL}/states/all", params=params, headers=self._bearer()
            )
        if response.status_code == 429:
            raw = response.headers.get("X-Rate-Limit-Retry-After-Seconds")
            retry = _float(float(raw)) if raw and raw.replace(".", "", 1).isdigit() else None
            raise RateLimitedError(retry or DEFAULT_RETRY_S, "OpenSky daily request limit reached")
        response.raise_for_status()
        remaining = response.headers.get("X-Rate-Limit-Remaining")
        credits = int(remaining) if remaining and remaining.lstrip("-").isdigit() else None
        return parse_states(response.json(), credits)
