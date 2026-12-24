"""Radar: the Environment Canada adapter, and /api/weather/radar with a fake source."""

from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from market_terminal.adapters.eccc import (
    MERCATOR_M,
    WMS_URL,
    EnvironmentCanada,
    parse_radar_times,
    parse_times,
    tile_bbox,
)
from market_terminal.api import weather
from market_terminal.api.weather import RadarFeed
from market_terminal.app import TOKEN_HEADER, create_app
from market_terminal.config import Settings
from market_terminal.domain.weather import RadarKind
from tests.conftest import FIXTURES

CAPABILITIES = (FIXTURES / "eccc_radar_capabilities.xml").read_bytes()
LATEST = 1798133760  # 2026-12-24T17:36:00Z
PNG = {"content-type": "image/png"}


def test_reads_frame_times_from_capabilities() -> None:
    times = parse_radar_times(CAPABILITIES, "RADAR_1KM_RRAI")
    assert len(times) == 31  # 3 hours, both ends included
    assert times[-1] == LATEST and times[-1] - times[0] == 3 * 3600
    assert times[1] - times[0] == 360


def test_missing_layer_and_bad_step_are_errors() -> None:
    with pytest.raises(ValueError, match="RADAR_1KM_RSNO"):
        parse_radar_times(CAPABILITIES, "RADAR_1KM_RSNO")
    with pytest.raises(ValueError, match="time step"):
        parse_times("2026-12-24T14:36:00Z/2026-12-24T17:36:00Z/PT0M")


def test_time_list() -> None:
    assert parse_times("2026-12-24T17:36:00Z, 2026-12-24T17:30:00Z") == [LATEST - 360, LATEST]


def test_tile_bounds() -> None:
    m = f"{MERCATOR_M:.4f}"
    assert tile_bbox(0, 0, 0) == f"-{m},-{m},{m},{m}"
    assert tile_bbox(1, 1, 0) == f"0.0000,0.0000,{m},{m}"  # north-east quarter


@respx.mock
def test_tile_request() -> None:
    route = respx.get(WMS_URL).mock(return_value=httpx.Response(200, content=b"png", headers=PNG))
    assert EnvironmentCanada().tile("snow", LATEST, 1, 1, 0) == b"png"
    params = route.calls.last.request.url.params
    assert params["LAYERS"] == "RADAR_1KM_RSNO" and params["TIME"] == "2026-12-24T17:36:00Z"
    assert params["CRS"] == "EPSG:3857" and params["TRANSPARENT"] == "TRUE"


@respx.mock
def test_xml_error_with_status_200_is_an_error() -> None:
    respx.get(WMS_URL).mock(
        return_value=httpx.Response(200, text="<x/>", headers={"content-type": "text/xml"})
    )
    with pytest.raises(ValueError, match="instead of an image"):
        EnvironmentCanada().tile("rain", LATEST, 0, 0, 0)


class FakeRadar:
    source_label = "Fake Radar"

    def __init__(self) -> None:
        self.frame_calls = 0
        self.tile_calls: list[tuple[RadarKind, int, int, int, int]] = []
        self.error: Exception | None = None

    def frames(self, kind: RadarKind) -> list[int]:
        self.frame_calls += 1
        if self.error:
            raise self.error
        return [LATEST - 360, LATEST]

    def tile(self, kind: RadarKind, time: int, z: int, x: int, y: int) -> bytes:
        self.tile_calls.append((kind, time, z, x, y))
        if self.error:
            raise self.error
        return b"tile"

    def legend(self, kind: RadarKind) -> bytes:
        return b"legend"


@pytest.fixture
def source() -> FakeRadar:
    return FakeRadar()


@pytest.fixture
def client(tmp_path: Path, source: FakeRadar) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    with TestClient(create_app(settings, providers={}, radar_source=source)) as c:
        yield c


def test_api_lists_frames(client: TestClient) -> None:
    body = client.get("/api/weather/radar/rain").json()
    assert body["frames"] == [LATEST - 360, LATEST]
    assert body["source"] == "Fake Radar" and body["error"] is None
    assert client.get("/api/weather/radar/hail").status_code == 422


def test_api_serves_and_caches_tiles(client: TestClient, source: FakeRadar) -> None:
    url = f"/api/weather/radar/rain/{LATEST}/5/9/11.png"
    for _ in range(2):
        response = client.get(url)
        assert response.content == b"tile" and response.headers["content-type"] == "image/png"
    assert source.tile_calls == [("rain", LATEST, 5, 9, 11)]
    assert client.get("/api/weather/radar/rain/legend.png").content == b"legend"


@pytest.mark.parametrize(
    "path", [f"{LATEST + 1}/5/9/11", f"{LATEST}/5/32/0", f"{LATEST}/9/0/0", f"{LATEST}/-1/0/0"]
)
def test_unknown_frames_and_tiles_never_reach_the_source(
    client: TestClient, source: FakeRadar, path: str
) -> None:
    assert client.get(f"/api/weather/radar/rain/{path}.png").status_code == 404
    assert source.tile_calls == []


def test_tile_failure_is_502_and_not_cached(client: TestClient, source: FakeRadar) -> None:
    client.get("/api/weather/radar/rain")
    source.error = RuntimeError("down")
    url = f"/api/weather/radar/rain/{LATEST}/0/0/0.png"
    assert client.get(url).status_code == 502
    source.error = None
    assert client.get(url).status_code == 200


def test_tiles_need_the_session_token(tmp_path: Path, source: FakeRadar) -> None:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False, api_token="secret")
    url = f"/api/weather/radar/rain/{LATEST}/0/0/0.png"
    with TestClient(create_app(settings, providers={}, radar_source=source)) as c:
        assert c.get(url).status_code == 401
        assert c.get(url, headers={TOKEN_HEADER: "secret"}).status_code == 200


def test_failure_keeps_last_frames_and_waits_before_retrying(source: FakeRadar) -> None:
    now = [0.0]
    feed = RadarFeed(source, clock=lambda: now[0])
    feed.frames("rain")
    feed.frames("rain")
    assert source.frame_calls == 1
    source.error = RuntimeError("down")
    now[0] = weather.FRAMES_TTL_S
    failed = feed.frames("rain")
    assert failed.frames == [LATEST - 360, LATEST] and "Fake Radar" in (failed.error or "")
    feed.frames("rain")
    assert source.frame_calls == 2
    source.error = None
    now[0] += weather.FRAMES_RETRY_S
    assert feed.frames("rain").error is None


def test_old_tiles_are_dropped(source: FakeRadar, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(weather, "MAX_TILES", 2)
    feed = RadarFeed(source)
    for x in (0, 1, 2, 0):
        feed.tile("rain", LATEST, 3, x, 0)
    assert [c[3] for c in source.tile_calls] == [0, 1, 2, 0]
