"""European Central Bank SDMX data API (https://data.ecb.europa.eu/help/api/data). Free, no key.

Our provider code is "FLOW/KEY", e.g. "EXR/D.USD.EUR.SP00.A" (EUR/USD reference rate).
We request `format=csvdata`, which has one row per observation with columns including
TIME_PERIOD and OBS_VALUE (and TITLE, UNIT, FREQ when published). Periods may be a day
("2026-11-18"), a month ("2026-10"), a quarter ("2026-Q3") or a year ("2026"); each is
stored on the first day of the period.
"""

from __future__ import annotations

import csv
import io
import re
from datetime import date

import httpx

from market_terminal.domain.models import FetchedSeries, Observation

DATA_URL = "https://data-api.ecb.europa.eu/service/data"
TIMEOUT_S = 30

_FREQUENCIES = {
    "D": "Business daily",
    "M": "Monthly",
    "Q": "Quarterly",
    "A": "Annual",
    "W": "Weekly",
}


class EuropeanCentralBank:
    name = "ecb"
    source_label = "European Central Bank"

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        flow, sep, key = code.partition("/")
        if not sep or not flow or not key:
            raise ValueError(f"ECB code must look like FLOW/KEY, got {code!r}")
        params = {"format": "csvdata"}
        if start:
            params["startPeriod"] = start.isoformat()
        response = self._client.get(f"{DATA_URL}/{flow}/{key}", params=params)
        response.raise_for_status()
        return parse_csv(response.text)


def parse_period(raw: str) -> date:
    """First day of an SDMX period: day, month, quarter ("2026-Q3") or year."""
    if match := re.fullmatch(r"(\d{4})-Q([1-4])", raw):
        return date(int(match[1]), (int(match[2]) - 1) * 3 + 1, 1)
    if re.fullmatch(r"\d{4}", raw):
        return date(int(raw), 1, 1)
    if re.fullmatch(r"\d{4}-\d{2}", raw):
        return date.fromisoformat(f"{raw}-01")
    return date.fromisoformat(raw)


def parse_csv(text: str) -> FetchedSeries:
    reader = csv.DictReader(io.StringIO(text))
    by_date: dict[date, float] = {}
    first: dict[str, str] = {}
    for row in reader:
        if not first:
            first = row
        raw = (row.get("OBS_VALUE") or "").strip()
        period = (row.get("TIME_PERIOD") or "").strip()
        if not raw or not period:
            continue  # the ECB leaves OBS_VALUE empty for missing observations
        by_date[parse_period(period)] = float(raw)

    return FetchedSeries(
        observations=[Observation(d, v) for d, v in sorted(by_date.items())],
        title=first.get("TITLE", "").strip(),
        unit=first.get("UNIT", "").strip(),
        frequency=_FREQUENCIES.get(first.get("FREQ", "").strip(), ""),
    )
