import httpx
import pytest
import respx

from market_terminal.adapters.opensky import API_URL, TOKEN_URL, OpenSky, parse_states
from market_terminal.domain.models import BBox
from market_terminal.domain.ports import RateLimitedError
from tests.conftest import load_fixture

STATES_URL = f"{API_URL}/states/all"


def test_parses_states_and_drops_rows_without_position() -> None:
    snap = parse_states(load_fixture("opensky_states.json"), 399)
    assert snap.time == 1766400000
    assert snap.credits_remaining == 399
    assert [s.icao24 for s in snap.states] == ["c07c7b", "c05f02", "3c6444"]
    aca = snap.states[0]
    assert aca.callsign == "ACA871"  # padding trimmed
    assert (aca.lon, aca.lat) == (-73.4521, 45.6123)
    assert aca.velocity == 245.3 and aca.true_track == 72.4
    assert aca.squawk == "2346" and aca.category == 6 and not aca.on_ground


def test_tolerates_missing_values_and_category() -> None:
    snap = parse_states(load_fixture("opensky_states.json"))
    wja, dlh = snap.states[1], snap.states[2]
    assert wja.on_ground and wja.baro_altitude is None and wja.squawk is None
    assert dlh.category is None  # row without the extended field


def test_null_states_means_empty() -> None:
    assert parse_states({"time": 1, "states": None}).states == []


@respx.mock
def test_requests_box_anonymously_and_reads_credits() -> None:
    route = respx.get(STATES_URL).mock(
        return_value=httpx.Response(
            200, json=load_fixture("opensky_states.json"), headers={"X-Rate-Limit-Remaining": "396"}
        )
    )
    source = OpenSky()
    snap = source.states(BBox(45, -80, 47, -73))
    params = route.calls.last.request.url.params
    assert (params["lamin"], params["lomin"], params["lamax"], params["lomax"]) == (
        "45",
        "-80",
        "47",
        "-73",
    )
    assert params["extended"] == "1"
    assert "Authorization" not in route.calls.last.request.headers
    assert snap.credits_remaining == 396
    assert source.min_interval == 10


@respx.mock
def test_world_request_has_no_box() -> None:
    route = respx.get(STATES_URL).mock(return_value=httpx.Response(200, json={"time": 1}))
    OpenSky().states(None)
    assert "lamin" not in route.calls.last.request.url.params


@respx.mock
def test_rate_limit_raises_with_retry_after() -> None:
    respx.get(STATES_URL).mock(
        return_value=httpx.Response(429, headers={"X-Rate-Limit-Retry-After-Seconds": "3600"})
    )
    with pytest.raises(RateLimitedError) as info:
        OpenSky().states(None)
    assert info.value.retry_after == 3600


@respx.mock
def test_client_credentials_token_is_fetched_once_and_sent() -> None:
    token = respx.post(TOKEN_URL).mock(
        return_value=httpx.Response(200, json={"access_token": "tok", "expires_in": 1800})
    )
    states = respx.get(STATES_URL).mock(return_value=httpx.Response(200, json={"time": 1}))
    source = OpenSky("id", "secret")
    source.states(None)
    source.states(None)
    assert token.call_count == 1
    assert b"grant_type=client_credentials" in token.calls.last.request.content
    assert states.calls.last.request.headers["Authorization"] == "Bearer tok"
    assert source.min_interval == 5


@respx.mock
def test_refreshes_token_once_on_401() -> None:
    token = respx.post(TOKEN_URL).mock(
        return_value=httpx.Response(200, json={"access_token": "tok", "expires_in": 1800})
    )
    respx.get(STATES_URL).mock(
        side_effect=[httpx.Response(401), httpx.Response(200, json={"time": 1})]
    )
    OpenSky("id", "secret").states(None)
    assert token.call_count == 2
