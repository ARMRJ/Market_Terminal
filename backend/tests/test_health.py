from fastapi.testclient import TestClient

from market_terminal import __version__
from market_terminal.app import TOKEN_HEADER, create_app
from market_terminal.config import Settings


def test_health_without_token_configured() -> None:
    client = TestClient(create_app(Settings(api_token="")))
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": __version__}


def test_rejects_missing_token() -> None:
    client = TestClient(create_app(Settings(api_token="secret")))
    assert client.get("/api/health").status_code == 401


def test_rejects_wrong_token() -> None:
    client = TestClient(create_app(Settings(api_token="secret")))
    assert client.get("/api/health", headers={TOKEN_HEADER: "nope"}).status_code == 401


def test_accepts_correct_token() -> None:
    client = TestClient(create_app(Settings(api_token="secret")))
    response = client.get("/api/health", headers={TOKEN_HEADER: "secret"})
    assert response.status_code == 200
