"""Prices over a period for W's small charts. All values are made up."""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.adapters.yahoo import YahooFinance
from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import Bar, FetchedSeries, Observation, SeriesDef
from market_terminal.store.series_store import PERIOD_STARTS
from tests.conftest import FakeProvider
from tests.test_yahoo_adapter import FakeYahoo

LAST = date(2026, 6, 30)


@pytest.fixture
def yahoo() -> FakeYahoo:
    return FakeYahoo()


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider, yahoo: FakeYahoo) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    providers = {"boc": fake_provider, "yfinance": YahooFinance(yahoo)}
    with TestClient(create_app(settings, providers=providers)) as test_client:
        yield test_client


def save_bars(client: TestClient, code: str, days: int) -> None:
    """One bar a day up to LAST; the close is the day's number, counting back from LAST."""
    store = client.app.state.store  # type: ignore[attr-defined]
    store.add_series(
        SeriesDef(
            series_id=f"EQ:{code}",
            provider="yfinance",
            provider_code=code,
            title=code,
            unit="",
            frequency="daily",
            kind="bars",
        )
    )
    bars = [
        Bar(LAST - timedelta(days=n), 1000 - n, 1001 - n, 999 - n, 1000 - n, 1, 10)
        for n in range(days)
    ]
    store.save(f"EQ:{code}", FetchedSeries(bars=bars), "Test", datetime.now(UTC))


def get(client: TestClient, *ids: str, **params: object) -> list[dict[str, object]]:
    response = client.get("/api/history", params={"ids": list(ids), **params})  # type: ignore[dict-item]
    assert response.status_code == 200
    return response.json()


def test_a_period_starts_after_its_base(client: TestClient) -> None:
    save_bars(client, "AAA", 400)
    [month] = get(client, "AAA", period="1M")
    assert month["end"] == "2026-06-30"
    assert month["base"] == 969  # May 30, 31 days before
    closes = month["closes"]
    assert isinstance(closes, list)
    assert closes[0] == 970 and closes[-1] == 1000 and len(closes) == 31
    assert month["highs"] is None  # not asked for


def test_every_period_agrees_with_the_change_in_quotes(client: TestClient) -> None:
    save_bars(client, "AAA", 400)
    [quote] = client.get("/api/quotes", params={"ids": ["AAA"]}).json()
    for period, field in {
        "1M": "change_1m_pct",
        "YTD": "change_ytd_pct",
        "1Y": "change_1y_pct",
    }.items():
        [history] = get(client, "AAA", period=period)
        base = history["base"]
        assert isinstance(base, float)
        assert (1000 - base) / base * 100 == pytest.approx(quote[field])


def test_long_periods_are_weekly_and_keep_extremes(client: TestClient) -> None:
    save_bars(client, "AAA", 21)  # Wed June 10 to Tue June 30
    [history] = get(client, "AAA", period="5Y", bars=True)
    assert history["closes"] == [984, 991, 998, 1000]  # Sundays, then the last day
    assert history["opens"] == [980, 985, 992, 999]
    assert history["highs"] == [985, 992, 999, 1001]
    assert history["lows"] == [979, 984, 991, 998]
    assert history["volumes"] == [50, 70, 70, 20]
    assert history["base"] is None  # younger than the period


def test_value_series_have_no_bars(client: TestClient) -> None:
    store = client.app.state.store  # type: ignore[attr-defined]
    observations = [Observation(LAST - timedelta(days=n), 1.4) for n in range(3)]
    store.save("FX:USDCAD", FetchedSeries(observations=observations), "BoC", datetime.now(UTC))
    [history] = get(client, "USDCAD", bars=True)
    assert history["closes"] == [1.4, 1.4, 1.4]
    assert history["highs"] is None and history["volumes"] is None


def test_order_is_kept_and_unknown_symbols_fetch_nothing(
    client: TestClient, yahoo: FakeYahoo
) -> None:
    save_bars(client, "AAA", 3)
    found = get(client, "NOPE", "AAA", "EURCAD", "AAA")
    assert [h["symbol"] for h in found] == ["NOPE", "AAA", "EURCAD", "AAA"]
    assert [h["end"] for h in found] == [None, "2026-06-30", None, "2026-06-30"]
    assert yahoo.calls == []


@pytest.mark.parametrize("period", PERIOD_STARTS)
def test_every_period_works(client: TestClient, period: str) -> None:
    save_bars(client, "AAA", 3)
    [history] = get(client, "AAA", period=period)
    assert history["closes"]


def test_unknown_period_is_refused(client: TestClient) -> None:
    response = client.get("/api/history", params={"ids": ["AAA"], "period": "1 YEAR; DROP"})
    assert response.status_code == 422
