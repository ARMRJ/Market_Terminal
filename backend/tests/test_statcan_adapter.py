import json
from datetime import date
from pathlib import Path

import httpx
import pytest
import respx

from market_terminal.adapters.statcan import (
    WDS_URL,
    StatisticsCanada,
    parse_response,
    vector_id,
)

PAYLOAD = json.loads((Path(__file__).parent / "fixtures" / "statcan_v41690973.json").read_text())
URL = f"{WDS_URL}/getDataFromVectorByReferencePeriodRange"


def test_parses_sorted_values_and_skips_null() -> None:
    fetched = parse_response(PAYLOAD, 41690973)
    assert [(o.date, o.value) for o in fetched.observations] == [
        (date(2026, 8, 1), 164.5),
        (date(2026, 9, 1), 164.8),
    ]
    assert fetched.frequency == "Monthly"


def test_vector_id_accepts_optional_v() -> None:
    assert vector_id("v41690973") == 41690973
    assert vector_id("41690973") == 41690973
    with pytest.raises(ValueError, match="vector id"):
        vector_id("CPI")


def test_failed_status_raises() -> None:
    with pytest.raises(ValueError, match="no data"):
        parse_response([{"status": "FAILED", "object": "Invalid vector"}], 1)


def test_missing_vector_raises() -> None:
    with pytest.raises(ValueError, match="no vector"):
        parse_response(PAYLOAD, 2062815)


@respx.mock
def test_fetch_sends_vector_and_period_range() -> None:
    route = respx.get(URL).mock(return_value=httpx.Response(200, json=PAYLOAD))
    fetched = StatisticsCanada().fetch("v41690973", date(2026, 8, 1))
    assert len(fetched.observations) == 2
    params = route.calls.last.request.url.params
    assert params["vectorIds"] == '"41690973"'
    assert params["startRefPeriod"] == "2026-08-01"
    assert params["endReferencePeriod"] == date.today().isoformat()


@respx.mock
def test_full_history_starts_early() -> None:
    route = respx.get(URL).mock(return_value=httpx.Response(200, json=PAYLOAD))
    StatisticsCanada().fetch("v41690973")
    assert route.calls.last.request.url.params["startRefPeriod"] == "1900-01-01"


@respx.mock
def test_fetch_raises_on_http_error() -> None:
    respx.get(URL).mock(return_value=httpx.Response(503))
    with pytest.raises(httpx.HTTPStatusError):
        StatisticsCanada().fetch("v41690973")
