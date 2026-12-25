"""Excel export, read back with openpyxl."""

import io
import time
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import openpyxl
import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import (
    Bar,
    CorporateAction,
    FetchedSeries,
    IngestRun,
    Observation,
    SeriesDef,
)
from market_terminal.services.excel import export_series, sheet_name
from market_terminal.store import SeriesStore
from tests.conftest import FakeProvider

NOW = datetime(2026, 11, 18, 22, 0, tzinfo=UTC)
D1, D2, D3 = date(2026, 11, 16), date(2026, 11, 17), date(2026, 11, 18)
STOCK = SeriesDef(
    "EQ:X",
    "p",
    "X",
    "=1+1",  # a hostile name must stay text
    "USD",
    "Daily",
    kind="bars",
    currency="USD",
    source_name="Yahoo Finance",
    attributes={"exchange": "NYSE"},
)
RATE = SeriesDef("RATE:R", "p", "R", "A rate", "Percent", "Daily", attributes={"tenor": "10Y"})


def fill(store: SeriesStore) -> None:
    store.add_series(STOCK)
    store.add_series(RATE)
    bars = [Bar(D1, 9, 11, 8, 10, 10, 500), Bar(D3, 10, 12, 9, 11, 11, None)]
    actions = [CorporateAction(D2, "dividend", 1.0)]
    store.save("EQ:X", FetchedSeries(bars=bars, actions=actions), "Yahoo Finance", NOW)
    values = [Observation(date(1890, 1, 1), 5.0), Observation(D1, 3.0), Observation(D2, 3.1)]
    store.save("RATE:R", FetchedSeries(observations=values), "p", NOW)
    store.record_run(IngestRun("EQ:X", NOW, NOW, "ok", 2))


def read(content: bytes) -> dict[str, list[tuple[Any, ...]]]:
    book = openpyxl.load_workbook(io.BytesIO(content))
    return {sheet.title: list(sheet.iter_rows(values_only=True)) for sheet in book}


def day(d: date) -> datetime:
    return datetime(d.year, d.month, d.day)


@pytest.fixture
def store() -> SeriesStore:
    store = SeriesStore(":memory:")
    fill(store)
    return store


def test_workbook_has_details_combined_and_one_sheet_each(store: SeriesStore) -> None:
    sheets = read(export_series(store, [STOCK, RATE]))
    assert list(sheets) == ["Series", "Combined", "EQ X", "RATE R"]

    header, stock, rate = sheets["Series"]
    details = dict(zip(header, stock, strict=True))
    assert details["ID"] == "EQ:X" and details["Name"] == "=1+1"
    assert (details["Source"], details["Units"]) == ("Yahoo Finance", "USD")
    assert details["Last date"] == day(D3) and details["Updated (UTC)"] == datetime(
        2026, 11, 18, 22, 0
    )
    assert details["Exchange"] == "NYSE" and details["Sheet"] == "EQ X"
    assert dict(zip(header, rate, strict=True))["Tenor"] == "10Y"

    assert sheets["EQ X"] == [
        (
            *("Date", "Open", "High", "Low", "Close", "Adj close", "Volume"),
            *("Dividend", "Capital gain", "Split"),
        ),
        (day(D1), 9, 11, 8, 10, 9, 500, None, None, None),
        (day(D2), None, None, None, None, None, None, 1, None, None),
        (day(D3), 10, 12, 9, 11, 11, None, None, None, None),
    ]
    assert sheets["Combined"] == [
        ("Date", "EQ:X", "RATE:R"),
        ("1890-01-01", None, 5),  # before Excel's first date: text
        (day(D1), 10, 3),
        (day(D2), None, 3.1),
        (day(D3), 11, None),
    ]


def test_names_are_text_not_formulas(store: SeriesStore) -> None:
    book = openpyxl.load_workbook(io.BytesIO(export_series(store, [STOCK])))
    assert book["Series"]["B2"].data_type != "f"


def test_date_range_and_single_series(store: SeriesStore) -> None:
    sheets = read(export_series(store, [RATE], start=D1, end=D1))
    assert list(sheets) == ["Series", "RATE R"]  # nothing to combine
    assert sheets["RATE R"] == [("Date", "Value"), (day(D1), 3)]


def test_sheet_names_are_valid_and_unique() -> None:
    used: set[str] = set()
    assert sheet_name("INDEX:^GSPC", used) == "INDEX ^GSPC"
    long = "MACRO:" + "A" * 40
    first, second = sheet_name(long, used), sheet_name(long.lower(), used)
    assert len(first) == len(second) == 31 and second.endswith(" (2)")
    assert sheet_name("a/b\\c[d]*?", used) == "a b c d"


def test_large_export_is_reasonably_fast() -> None:
    store = SeriesStore(":memory:")
    first = date(1985, 1, 1)
    bars = [Bar(first + timedelta(days=i), 1, 2, 0.5, 1.5, 1.5, 100) for i in range(10_000)]
    wanted = []
    for i in range(3):
        s = SeriesDef(f"EQ:S{i}", "p", f"S{i}", "S", kind="bars")
        store.add_series(s)
        store.save(s.series_id, FetchedSeries(bars=bars), "p", NOW)
        wanted.append(s)
    started = time.perf_counter()
    export_series(store, wanted)
    assert time.perf_counter() - started < 20


@pytest.fixture
def client(tmp_path: Path, fake_provider: FakeProvider) -> Iterator[TestClient]:
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False)
    app = create_app(settings, providers={"boc": fake_provider})
    with TestClient(app) as test_client:
        fill(app.state.store)
        yield test_client


def test_download(client: TestClient) -> None:
    response = client.get("/api/export/series.xlsx", params={"ids": ["EQ:X", "RATE:R", "EQ:X"]})
    assert response.status_code == 200
    assert "spreadsheetml" in response.headers["content-type"]
    assert len(read(response.content)["Series"]) == 3  # the repeated id counts once


def test_bad_requests(client: TestClient) -> None:
    def status(**params: object) -> int:
        return client.get("/api/export/series.xlsx", params=params).status_code  # type: ignore[arg-type]

    assert status(ids=["EQ:NOPE"]) == 404
    assert status() == 422
    assert status(ids=["EQ:X"], start="2026-11-18", end="2026-11-01") == 422
