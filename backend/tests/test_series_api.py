from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from tests.conftest import FakeProvider


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    app = create_app(settings, providers={"boc": fake_provider})
    with TestClient(app) as test_client:  # runs the lifespan: store + catalog seed
        yield test_client


def test_lists_catalog_series_before_any_ingest(client: TestClient) -> None:
    listed = {s["id"]: s for s in client.get("/api/series").json()}
    usdcad = listed["FX:USDCAD"]
    assert {"RATE:CA.POLICY", "FX:EURCAD"} <= listed.keys()
    assert usdcad["as_of"] is None and usdcad["sources"] == [] and usdcad["last_date"] is None


def test_refresh_then_read_points(client: TestClient) -> None:
    info = client.post("/api/series/FX:USDCAD/refresh").json()
    assert info["last_ingest"]["status"] == "ok"
    assert info["sources"] == ["Bank of Canada"]
    assert info["last_date"] == "2026-11-18"
    assert info["as_of"] is not None

    data = client.get("/api/series/FX:USDCAD").json()
    assert data["points"] == [
        {"time": "2026-11-16", "value": 1.4298},
        {"time": "2026-11-17", "value": 1.4291},
        {"time": "2026-11-18", "value": 1.4326},
    ]


def test_resolves_short_code_and_filters_range(client: TestClient) -> None:
    client.post("/api/series/USDCAD/refresh")
    data = client.get("/api/series/usdcad", params={"start": "2026-11-17"}).json()
    assert data["series"]["id"] == "FX:USDCAD"
    assert [p["time"] for p in data["points"]] == ["2026-11-17", "2026-11-18"]


def test_unknown_series_is_404(client: TestClient) -> None:
    response = client.get("/api/series/ZZZZ")
    assert response.status_code == 404
    assert "ZZZZ" in response.json()["detail"]


def test_refresh_reports_provider_errors(client: TestClient, fake_provider: FakeProvider) -> None:
    fake_provider.error = ConnectionError("network down")
    info = client.post("/api/series/FX:USDCAD/refresh").json()
    assert info["last_ingest"]["status"] == "error"
    assert "network down" in info["last_ingest"]["error"]
    assert info["as_of"] is None


def test_search_matches_code_id_and_title(client: TestClient) -> None:
    def ids(q: str) -> list[str]:
        return [h["id"] for h in client.get("/api/series/search", params={"q": q}).json()]

    assert ids("usdcad") == ["FX:USDCAD"]
    assert ids("FX:USD") == ["FX:USDCAD"]
    assert ids("usd/cad") == ["FX:USDCAD"]
    assert ids("nomatch") == []
    assert ids("") == []
