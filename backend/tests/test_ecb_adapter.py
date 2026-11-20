from datetime import date
from pathlib import Path

import httpx
import pytest
import respx

from market_terminal.adapters.ecb import DATA_URL, EuropeanCentralBank, parse_csv, parse_period

CSV = (Path(__file__).parent / "fixtures" / "ecb_exr_usd.csv").read_text()
URL = f"{DATA_URL}/EXR/D.USD.EUR.SP00.A"


def test_parses_sorted_values_and_skips_missing() -> None:
    fetched = parse_csv(CSV)
    assert [(o.date, o.value) for o in fetched.observations] == [
        (date(2026, 11, 16), 1.0598),
        (date(2026, 11, 17), 1.0612),
    ]
    assert fetched.title == "US dollar/Euro"
    assert fetched.frequency == "Business daily"


def test_parses_sdmx_periods() -> None:
    assert parse_period("2026-11-18") == date(2026, 11, 18)
    assert parse_period("2026-10") == date(2026, 10, 1)
    assert parse_period("2026-Q3") == date(2026, 7, 1)
    assert parse_period("2026") == date(2026, 1, 1)


def test_empty_response_gives_no_observations() -> None:
    assert parse_csv("").observations == []


@respx.mock
def test_fetch_builds_flow_key_url_and_start_period() -> None:
    route = respx.get(URL).mock(return_value=httpx.Response(200, text=CSV))
    fetched = EuropeanCentralBank().fetch("EXR/D.USD.EUR.SP00.A", date(2026, 11, 10))
    assert len(fetched.observations) == 2
    params = route.calls.last.request.url.params
    assert params["format"] == "csvdata" and params["startPeriod"] == "2026-11-10"


def test_rejects_malformed_code() -> None:
    with pytest.raises(ValueError, match="FLOW/KEY"):
        EuropeanCentralBank().fetch("EXR")


@respx.mock
def test_fetch_raises_on_http_error() -> None:
    respx.get(URL).mock(return_value=httpx.Response(500))
    with pytest.raises(httpx.HTTPStatusError):
        EuropeanCentralBank().fetch("EXR/D.USD.EUR.SP00.A")
