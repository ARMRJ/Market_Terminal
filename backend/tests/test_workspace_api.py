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


def sheet(*symbols: str) -> dict[str, object]:
    return {"version": 1, "data": {"rows": list(symbols)}, "symbols": list(symbols)}


def names(client: TestClient) -> list[str]:
    return [w["name"] for w in client.get("/api/worksheets").json()]


def test_worksheets_crud(client: TestClient) -> None:
    saved = client.put("/api/worksheets/Tech", json=sheet("aapl", "MSFT", "AAPL")).json()
    assert saved["symbols"] == ["AAPL", "MSFT"] and saved["position"] == 0
    assert saved["data"] == {"rows": ["aapl", "MSFT", "AAPL"]}  # stored as sent
    client.put("/api/worksheets/fx", json=sheet("USDCAD"))
    assert names(client) == ["Tech", "fx"]  # tab order: oldest first

    client.put("/api/worksheets/Tech", json=sheet("NVDA"))
    tech = client.get("/api/worksheets").json()[0]
    assert tech["symbols"] == ["NVDA"] and tech["position"] == 0  # replacing keeps its place

    assert client.delete("/api/worksheets/Tech").status_code == 204
    assert client.delete("/api/worksheets/Tech").status_code == 404
    assert names(client) == ["fx"]


def test_rename_and_order_worksheets(client: TestClient) -> None:
    for name in ("A", "B", "C"):
        client.put(f"/api/worksheets/{name}", json=sheet())
    assert client.post("/api/worksheets/B/rename", json={"name": "C"}).status_code == 409
    assert client.post("/api/worksheets/Z/rename", json={"name": "Y"}).status_code == 404
    assert client.post("/api/worksheets/B/rename", json={"name": " Banks "}).status_code == 204
    assert names(client) == ["A", "Banks", "C"]
    assert client.put("/api/worksheet-order", json={"names": ["C", "A"]}).status_code == 204
    assert names(client) == ["C", "A", "Banks"]


def test_oversized_worksheet_is_refused(client: TestClient) -> None:
    body = {"version": 1, "data": {"blob": "x" * 1_100_000}, "symbols": []}
    assert client.put("/api/worksheets/big", json=body).status_code == 413
