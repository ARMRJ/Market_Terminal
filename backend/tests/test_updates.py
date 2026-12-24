"""Fetching only what is missing, in the background when a screen asks."""

import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import (
    Bar,
    CorporateAction,
    FetchedSeries,
    Observation,
    SeriesDef,
)
from market_terminal.ingest import IngestService
from market_terminal.store import SeriesStore
from tests.conftest import FakeProvider

MONDAY = datetime(2026, 11, 16, 22, 0, tzinfo=UTC)
DAY = timedelta(days=1)


class FakePrices:
    """A provider of bars whose data the test changes."""

    name = "yfinance"
    source_label = "Yahoo Finance"

    def __init__(self) -> None:
        self.closes = {date(2026, 11, 2) + i * DAY: 100.0 + i for i in range(15)}  # to Nov 16
        self.actions: list[CorporateAction] = []
        self.calls: list[date | None] = []

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        self.calls.append(start)
        return FetchedSeries(
            bars=[
                Bar(d, c, c, c, c, c)
                for d, c in sorted(self.closes.items())
                if start is None or d >= start
            ],
            actions=[a for a in self.actions if start is None or a.ex_date >= start],
        )


class Prices:
    """A stock with its history stored on Monday; `next_day` moves to Tuesday."""

    def __init__(self) -> None:
        self.now = MONDAY
        self.provider = FakePrices()
        self.store = SeriesStore(":memory:")
        self.store.add_series(SeriesDef("EQ:X", "yfinance", "X", "X", "USD", "Daily", kind="bars"))
        self.service = IngestService(
            self.store, {"yfinance": self.provider}, clock=lambda: self.now
        )
        self.service.ingest("EQ:X")

    def next_day(self, close: float) -> None:
        self.now += DAY
        self.provider.closes[self.now.date()] = close


@pytest.fixture
def prices() -> Prices:
    return Prices()


OVERLAP_START = date(2026, 11, 2)  # 14 days before Nov 16


def test_only_the_missing_days_are_fetched(prices: Prices) -> None:
    prices.next_day(115)
    prices.service.ingest_due()
    assert prices.provider.calls == [None, OVERLAP_START]
    assert prices.store.last_date("EQ:X") == date(2026, 11, 17)


def test_new_dividend_needs_no_full_download(prices: Prices) -> None:
    prices.next_day(115)
    prices.provider.actions = [CorporateAction(date(2026, 11, 17), "dividend", 1.14)]
    prices.service.ingest_due()
    assert prices.provider.calls == [None, OVERLAP_START]
    assert prices.store.bars("EQ:X")[0].adj_close == pytest.approx(100 * 0.99)


def test_split_downloads_the_history_once(prices: Prices) -> None:
    prices.next_day(230)
    prices.provider.closes = {d: c / 2 for d, c in prices.provider.closes.items()}
    prices.provider.actions = [CorporateAction(date(2026, 11, 17), "split", 2.0)]
    prices.service.ingest_due()
    assert prices.provider.calls == [None, OVERLAP_START, None]
    assert prices.store.bars("EQ:X")[0].close == 50

    prices.next_day(116)
    prices.service.ingest_due()
    assert len(prices.provider.calls) == 4  # the split is known now


def test_restated_prices_download_the_history(prices: Prices) -> None:
    prices.next_day(115)
    prices.provider.closes[date(2026, 11, 10)] *= 1.01
    prices.service.ingest_due()
    assert prices.provider.calls[-1] is None


def test_partial_last_day_is_corrected_without_a_full_download(prices: Prices) -> None:
    prices.next_day(115)
    prices.provider.closes[date(2026, 11, 16)] = 120  # Monday was fetched mid-session
    prices.service.ingest_due()
    assert prices.provider.calls == [None, OVERLAP_START]
    assert prices.store.bars("EQ:X")[-2].close == 120


def test_history_is_downloaded_again_after_90_days(prices: Prices) -> None:
    prices.now += timedelta(days=90)
    prices.service.ingest("EQ:X")
    assert prices.provider.calls == [None, None]


def test_monthly_series_refetch_three_years(fake_provider: FakeProvider) -> None:
    store = SeriesStore(":memory:")
    store.add_series(SeriesDef("MACRO:M", "boc", "M", "M", "Index", "Monthly"))
    fake_provider.observations = [Observation(date(2026, 10, 1), 1.0)]
    service = IngestService(store, {"boc": fake_provider}, clock=lambda: MONDAY)
    service.ingest("MACRO:M")
    service.ingest("MACRO:M")
    assert fake_provider.calls[-1] == ("M", date(2023, 10, 2))


def test_remove_deletes_only_that_series(prices: Prices) -> None:
    store = prices.store
    store.add_series(SeriesDef("EQ:Y", "yfinance", "Y", "Y", kind="bars"))
    prices.provider.actions = [CorporateAction(date(2026, 11, 10), "dividend", 1)]
    prices.service.ingest("EQ:X")
    prices.service.ingest("EQ:Y")
    prices.service.remove("EQ:X")
    assert store.get_series("EQ:X") is None and store.last_run("EQ:X") is None
    assert store.bars("EQ:X") == [] and store.actions("EQ:X") == []
    assert store.bars("EQ:Y") and store.actions("EQ:Y")


# -- background ------------------------------------------------------------------------


def wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 10
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


class SlowProvider(FakeProvider):
    """Holds every fetch until `release` is set."""

    def __init__(self, observations: list[Observation]) -> None:
        super().__init__(observations)
        self.release = threading.Event()

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        result = super().fetch(code, start)
        assert self.release.wait(10)
        return result


def test_simultaneous_requests_cause_one_fetch() -> None:
    provider = SlowProvider([Observation(date(2026, 11, 16), 1.4)])
    store = SeriesStore(":memory:")
    store.add_series(SeriesDef("FX:USDCAD", "boc", "FXUSDCAD", "USD/CAD"))
    service = IngestService(store, {"boc": provider}, clock=lambda: MONDAY, background=True)
    try:
        assert all(service.update_if_due("FX:USDCAD") for _ in range(5))
        assert store.observations("FX:USDCAD") == []  # nobody waited for the provider
        provider.release.set()
        wait_until(lambda: not service.is_updating("FX:USDCAD"))
        assert len(provider.calls) == 1
        assert len(store.observations("FX:USDCAD")) == 1
        assert not service.update_if_due("FX:USDCAD")  # up to date now
    finally:
        provider.release.set()
        service.close()


def test_opening_a_series_returns_stored_data_then_updates(tmp_path: Path) -> None:
    provider = SlowProvider([Observation(date(2026, 11, 16), 1.4)])
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    app = create_app(settings, providers={"boc": provider})
    with TestClient(app) as client:
        store = app.state.store
        service = IngestService(store, {"boc": provider}, background=True)
        app.state.ingest = service
        try:
            old = FetchedSeries(observations=[Observation(date(2026, 11, 13), 1.3)])
            store.save("FX:USDCAD", old, "Bank of Canada", MONDAY)

            first = client.get("/api/series/USDCAD").json()
            assert first["series"]["updating"] is True
            assert [p["value"] for p in first["points"]] == [1.3]

            provider.release.set()
            wait_until(lambda: not service.is_updating("FX:USDCAD"))
            second = client.get("/api/series/USDCAD").json()
            assert [p["value"] for p in second["points"]] == [1.3, 1.4]
        finally:
            provider.release.set()
            service.close()
