from datetime import date

import httpx
import respx

from market_terminal.adapters.boc import VALET_URL, BankOfCanada, parse_observations
from tests.conftest import load_fixture

URL = f"{VALET_URL}/observations/FXUSDCAD/json"


def test_parses_values_sorted_and_skips_blanks() -> None:
    fetched = parse_observations(load_fixture("boc_fxusdcad.json"), "FXUSDCAD")
    assert [(o.date, o.value) for o in fetched.observations] == [
        (date(2026, 11, 16), 1.4298),
        (date(2026, 11, 17), 1.4291),
        (date(2026, 11, 18), 1.4326),
    ]


def test_parses_metadata() -> None:
    fetched = parse_observations(load_fixture("boc_fxusdcad.json"), "FXUSDCAD")
    assert fetched.title == "USD/CAD"
    assert fetched.unit == "Canadian dollars per US dollar"
    assert fetched.frequency == "Business daily"


def test_tolerates_missing_metadata_and_monthly_dates() -> None:
    payload = {"observations": [{"d": "2026-10", "CPI": {"v": "165.2"}}]}
    fetched = parse_observations(payload, "CPI")
    assert fetched.observations[0].date == date(2026, 10, 1)
    assert fetched.unit == ""


@respx.mock
def test_fetch_requests_full_history_without_start() -> None:
    route = respx.get(URL).mock(
        return_value=httpx.Response(200, json=load_fixture("boc_fxusdcad.json"))
    )
    fetched = BankOfCanada().fetch("FXUSDCAD")
    assert len(fetched.observations) == 3
    assert "start_date" not in route.calls.last.request.url.params


@respx.mock
def test_fetch_passes_start_date() -> None:
    route = respx.get(URL).mock(
        return_value=httpx.Response(200, json=load_fixture("boc_fxusdcad.json"))
    )
    BankOfCanada().fetch("FXUSDCAD", date(2026, 11, 10))
    assert route.calls.last.request.url.params["start_date"] == "2026-11-10"


@respx.mock
def test_fetch_raises_on_http_error() -> None:
    respx.get(URL).mock(return_value=httpx.Response(500))
    try:
        BankOfCanada().fetch("FXUSDCAD")
    except httpx.HTTPStatusError:
        return
    raise AssertionError("expected HTTPStatusError")
