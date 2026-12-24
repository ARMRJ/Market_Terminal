"""The whole app on a database from before the series database existed, with its scheduler
and background updates on, and fake providers."""

import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import duckdb
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import (
    Bar,
    CorporateAction,
    FetchedFeed,
    FetchedSeries,
    Observation,
)
from tests.conftest import FakeProvider
from tests.test_backup import old_database

TODAY = datetime.now(UTC).date()
EX_DATE = TODAY - timedelta(days=5)


class Prices:
    name = "yfinance"
    source_label = "Yahoo Finance"

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        days = [TODAY - timedelta(days=i) for i in range(30, -1, -1)]
        return FetchedSeries(
            bars=[Bar(d, 100, 100, 100, 100, 99 if d < EX_DATE else 100) for d in days],
            actions=[CorporateAction(EX_DATE, "dividend", 1.0)],
        )


class NoNews:
    name = "none"

    def fetch_feed(self, url: str) -> FetchedFeed:
        return FetchedFeed("")


def test_old_database_is_backed_up_migrated_and_repaired(tmp_path: Path) -> None:
    path = tmp_path / "market.duckdb"
    old_database(path)
    conn = duckdb.connect(str(path))
    conn.execute(
        "INSERT INTO series_registry (series_id, provider, provider_code, title, unit, "
        "frequency, description, kind, currency) "
        "VALUES ('EQ:DEMO', 'yfinance', 'DEMO', 'Demo', 'USD', 'Daily', 'DemoEx', 'bars', 'USD')"
    )
    conn.execute(
        "INSERT INTO bars VALUES ('EQ:DEMO', ?, 100, 100, 100, 100, 100, 1, 'Yahoo Finance', ?)",
        [TODAY - timedelta(days=20), datetime(2026, 11, 1)],
    )
    conn.close()

    feeds = tmp_path / "feeds.txt"
    feeds.write_text("")
    settings = Settings(data_dir=tmp_path, news_feeds_file=feeds)
    boc = FakeProvider([Observation(TODAY - timedelta(days=1), 1.4)])
    providers = {"boc": boc, "yfinance": Prices()}
    with TestClient(create_app(settings, providers=providers, news_provider=NoNews())) as client:

        def demo() -> dict[str, Any]:
            return client.get("/api/series/DEMO").json()

        assert len(demo()["points"]) >= 1  # stored data is there from the first request
        deadline = time.monotonic() + 20
        while demo()["series"]["updating"] or len(demo()["points"]) < 31:
            assert time.monotonic() < deadline, "no background update"
            time.sleep(0.05)

        data = demo()
        assert data["series"]["updating"] is False  # reopening doesn't fetch again
        assert data["series"]["attributes"] == {"exchange": "DemoEx"}
        assert data["series"]["source_name"] == "Yahoo Finance"
        assert data["bars"][0]["adj_close"] == 99  # old rows now match the new ones
        assert data["dividends"] == [{"time": EX_DATE.isoformat(), "value": 1.0}]

        while not list((tmp_path / "backups").glob("daily-*.duckdb")):
            assert time.monotonic() < deadline, "no daily backup"
            time.sleep(0.05)
        status = client.get("/api/database").json()
        assert status["last_backup"] and status["backup_error"] is None
        assert status["duplicates"] == []
    assert len(list((tmp_path / "backups").glob("migration-*.duckdb"))) == 1
