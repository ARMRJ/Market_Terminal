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
    with TestClient(create_app(settings, providers={"boc": fake_provider})) as test_client:
        yield test_client


DOC = {"tabs": [{"id": "tab-1", "panels": [{"mnemonic": "G", "args": ["AAPL"]}]}]}


def test_no_workspace_until_saved(client: TestClient) -> None:
    response = client.get("/api/workspace")
    assert response.status_code == 200 and response.json() is None


def test_save_and_load_round_trip(client: TestClient) -> None:
    saved = client.put("/api/workspace", json={"version": 1, "data": DOC}).json()
    assert saved["version"] == 1 and saved["data"] == DOC
    loaded = client.get("/api/workspace").json()
    assert loaded["data"] == DOC and loaded["version"] == 1


def test_save_replaces_previous(client: TestClient) -> None:
    client.put("/api/workspace", json={"version": 1, "data": DOC})
    client.put("/api/workspace", json={"version": 2, "data": {"tabs": []}})
    assert client.get("/api/workspace").json()["data"] == {"tabs": []}


def test_workspace_survives_restart(tmp_path: Path, fake_provider: FakeProvider) -> None:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    with TestClient(create_app(settings, providers={"boc": fake_provider})) as c:
        c.put("/api/workspace", json={"version": 1, "data": DOC})
    with TestClient(create_app(settings, providers={"boc": fake_provider})) as c:
        assert c.get("/api/workspace").json()["data"] == DOC


def test_oversized_workspace_is_refused(client: TestClient) -> None:
    big = {"blob": "x" * 2_100_000}
    assert client.put("/api/workspace", json={"version": 1, "data": big}).status_code == 413


def test_watchlists_crud(client: TestClient) -> None:
    saved = client.put("/api/watchlists/Tech", json={"symbols": ["aapl", "MSFT", "AAPL"]}).json()
    assert saved["symbols"] == ["AAPL", "MSFT"]
    client.put("/api/watchlists/fx", json={"symbols": ["USDCAD"]})
    names = [w["name"] for w in client.get("/api/watchlists").json()]
    assert names == ["fx", "Tech"]  # case-insensitive order

    client.put("/api/watchlists/Tech", json={"symbols": ["NVDA"]})
    tech = next(w for w in client.get("/api/watchlists").json() if w["name"] == "Tech")
    assert tech["symbols"] == ["NVDA"]

    assert client.delete("/api/watchlists/Tech").status_code == 204
    assert client.delete("/api/watchlists/Tech").status_code == 404
    assert [w["name"] for w in client.get("/api/watchlists").json()] == ["fx"]
