"""Adding tickers on demand and reading bars through the API, with a fake Yahoo client."""

from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.adapters.yahoo import YahooFinance
from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import FetchedSeries, Observation
from tests.conftest import FakeProvider
from tests.test_yahoo_adapter import FakeYahoo


@pytest.fixture
def yahoo() -> FakeYahoo:
    return FakeYahoo()


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider, yahoo: FakeYahoo) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    providers = {"boc": fake_provider, "yfinance": YahooFinance(yahoo)}
    with TestClient(create_app(settings, providers=providers)) as test_client:
        yield test_client


def test_add_registers_and_ingests_history(client: TestClient) -> None:
    response = client.post("/api/series", json={"symbol": "aapl"})
    assert response.status_code == 200
    info = response.json()
    assert info["id"] == "EQ:AAPL"
    assert info["kind"] == "bars" and info["currency"] == "USD"
    assert info["title"] == "Apple Inc."
    assert info["sources"] == ["Yahoo Finance"]
    assert info["last_date"] == "2026-11-18"


def test_add_is_idempotent(client: TestClient, yahoo: FakeYahoo) -> None:
    client.post("/api/series", json={"symbol": "AAPL"})
    client.post("/api/series", json={"symbol": "AAPL"})
    assert len(yahoo.calls) == 1  # second add found it in the registry


def test_bars_series_returns_candles_and_close_line(client: TestClient) -> None:
    client.post("/api/series", json={"symbol": "AAPL"})
    data = client.get("/api/series/AAPL").json()
    assert data["series"]["id"] == "EQ:AAPL"
    assert [p["value"] for p in data["points"]] == [228.1, 230.4, 232.7]  # close, as quoted
    first = data["bars"][0]
    assert first == {
        "time": "2026-11-16",
        "open": 226.5,
        "high": 228.9,
        "low": 225.0,
        "close": 228.1,
        # Ours: a $0.50 dividend on Nov 18, after a close of 230.4.
        "adj_close": pytest.approx(228.1 * (1 - 0.5 / 230.4)),
        "volume": 48_000_000,
    }


def test_dividends_and_details_are_returned(client: TestClient) -> None:
    client.post("/api/series", json={"symbol": "AAPL"})
    data = client.get("/api/series/AAPL").json()
    assert data["dividends"] == [{"time": "2026-11-18", "value": 0.5}]
    assert data["splits"] == [] and data["capital_gains"] == []
    assert data["series"]["attributes"]["sector"] == "Technology"
    earlier = client.get("/api/series/AAPL", params={"end": "2026-11-17"}).json()
    assert earlier["dividends"] == []


def test_usage_then_remove(client: TestClient) -> None:
    client.post("/api/series", json={"symbol": "AAPL"})
    client.put(
        "/api/worksheets/Tech",
        json={"version": 1, "data": {}, "symbols": ["aapl", "USDCAD"]},
    )
    client.put(
        "/api/portfolio/symbols/APPL", json={"quote_symbol": "AAPL", "price_currency": "USD"}
    )
    assert client.get("/api/series/EQ:AAPL/usage").json() == {
        "worksheets": ["Tech"],
        "positions": ["APPL"],
    }
    assert client.delete("/api/series/AAPL").status_code == 404  # full id only
    assert client.delete("/api/series/EQ:AAPL").status_code == 204
    assert client.get("/api/series/EQ:AAPL").status_code == 404


def test_values_series_has_no_bars(client: TestClient) -> None:
    client.post("/api/series/FX:USDCAD/refresh")
    data = client.get("/api/series/FX:USDCAD").json()
    assert data["bars"] is None and data["series"]["kind"] == "values"


def test_unknown_symbol_is_404(client: TestClient, yahoo: FakeYahoo) -> None:
    yahoo.meta = {}
    response = client.post("/api/series", json={"symbol": "NOPE"})
    assert response.status_code == 404
    assert "NOPE" in response.json()["detail"]


def test_unreachable_provider_is_502(client: TestClient, yahoo: FakeYahoo) -> None:
    def boom(symbol: str) -> dict[str, object]:
        raise ConnectionError("network down")

    yahoo.metadata = boom  # type: ignore[method-assign]
    response = client.post("/api/series", json={"symbol": "AAPL"})
    assert response.status_code == 502
    assert "network down" in response.json()["detail"]


def test_known_catalog_series_never_hits_yahoo(client: TestClient, yahoo: FakeYahoo) -> None:
    response = client.post("/api/series", json={"symbol": "USDCAD"})
    assert response.json()["id"] == "FX:USDCAD"
    assert yahoo.calls == []


def test_quotes_give_last_change_and_volume(client: TestClient) -> None:
    client.post("/api/series", json={"symbol": "AAPL"})
    [quote] = client.get("/api/quotes", params={"ids": ["AAPL"]}).json()
    assert quote["id"] == "EQ:AAPL" and quote["symbol"] == "AAPL"
    assert quote["last"] == 232.7
    assert quote["change"] == pytest.approx(2.3)
    assert quote["change_pct"] == pytest.approx(2.3 / 230.4 * 100)
    assert quote["volume"] == 55_000_000
    assert (quote["date"], quote["prev_date"]) == ("2026-11-18", "2026-11-17")
    assert quote["sources"] == ["Yahoo Finance"] and quote["error"] is None
    # The latest bar's range, and a 52-week range from bar highs and lows.
    assert quote["high"] is not None and quote["low"] is not None
    assert quote["high_52w"] >= quote["high"] and quote["low_52w"] <= quote["low"]
    # Three days of history: nothing a month or a year back yet.
    assert quote["change_1m_pct"] is None and quote["change_1y_pct"] is None


def test_quotes_keep_order_and_report_unknown_without_fetching(
    client: TestClient, yahoo: FakeYahoo
) -> None:
    client.post("/api/series/FX:USDCAD/refresh")
    quotes = client.get("/api/quotes", params={"ids": ["NOPE", "USDCAD"]}).json()
    assert [q["symbol"] for q in quotes] == ["NOPE", "USDCAD"]
    assert quotes[0]["id"] is None and "NOPE" in quotes[0]["error"]
    assert quotes[1]["last"] == 1.4326 and quotes[1]["volume"] is None
    assert yahoo.calls == []


def test_quotes_for_series_without_data(client: TestClient) -> None:
    [quote] = client.get("/api/quotes", params={"ids": ["FX:EURCAD"]}).json()
    assert quote["id"] == "FX:EURCAD"
    assert quote["last"] is None and quote["change"] is None and quote["date"] is None


def test_percent_series_have_no_percent_change(client: TestClient) -> None:
    store = client.app.state.store  # type: ignore[attr-defined]
    now = datetime.now(UTC)
    store.save(
        "RATE:CA.POLICY",
        FetchedSeries(
            observations=[Observation(date(2026, 10, 1), 2.5), Observation(date(2026, 12, 1), 2.25)]
        ),
        "Bank of Canada",
        now,
    )
    [quote] = client.get("/api/quotes", params={"ids": ["RATE:CA.POLICY"]}).json()
    assert quote["change"] == pytest.approx(-0.25)
    assert quote["change_pct"] is None
    assert quote["change_ytd_pct"] is None
