"""Statistics Canada Web Data Service (https://www.statcan.gc.ca/en/developers/wds). Free, no key.

Our provider code is a vector id, e.g. "v41690973" (CPI, all-items, Canada); the "v" is
optional. We call `getDataFromVectorByReferencePeriodRange`, which returns one JSON object
per vector:

    [{"status": "SUCCESS", "object": {"vectorId": 41690973, "vectorDataPoint": [
        {"refPer": "2026-10-01", "value": 165.3, "frequencyCode": 6, ...}, ...]}}]

`refPer` is the first day of the reference period, which is how we store periods too.
Suppressed or unavailable points come with a null value and are skipped. Values are as
published, in the table's scalar (e.g. millions); the catalog's unit says which.
"""

from __future__ import annotations

from datetime import date
from typing import Any

import httpx

from market_terminal.domain.models import FetchedSeries, Observation

WDS_URL = "https://www150.statcan.gc.ca/t1/wds/rest"
TIMEOUT_S = 30
#: Start of the range when fetching a full history.
EARLIEST = date(1900, 1, 1)

_FREQUENCIES = {1: "Daily", 2: "Weekly", 6: "Monthly", 9: "Quarterly", 12: "Annual"}


def vector_id(code: str) -> int:
    """`"v41690973"` or `"41690973"` → 41690973."""
    raw = code.strip().lower().removeprefix("v")
    if not raw.isdigit():
        raise ValueError(f"StatCan code must be a vector id like v41690973, got {code!r}")
    return int(raw)


class StatisticsCanada:
    name = "statcan"
    source_label = "Statistics Canada"

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        vector = vector_id(code)
        params = {
            "vectorIds": f'"{vector}"',
            "startRefPeriod": (start or EARLIEST).isoformat(),
            "endReferencePeriod": date.today().isoformat(),
        }
        response = self._client.get(
            f"{WDS_URL}/getDataFromVectorByReferencePeriodRange", params=params
        )
        response.raise_for_status()
        return parse_response(response.json(), vector)


def parse_response(payload: Any, vector: int) -> FetchedSeries:
    """Observations for `vector` from a WDS response. Raises if StatCan reports a failure."""
    entries = payload if isinstance(payload, list) else [payload]
    for entry in entries:
        obj = entry.get("object") if isinstance(entry, dict) else None
        if entry.get("status") != "SUCCESS" or not isinstance(obj, dict):
            raise ValueError(f"Statistics Canada returned no data for v{vector}: {obj or entry}")
        if obj.get("vectorId") not in (vector, str(vector)):
            continue
        points = obj.get("vectorDataPoint") or []
        by_date: dict[date, float] = {}
        frequency = ""
        for p in points:
            frequency = _FREQUENCIES.get(p.get("frequencyCode"), frequency)
            value = p.get("value")
            period = p.get("refPer")
            if value is None or not period:
                continue
            by_date[date.fromisoformat(period[:10])] = float(value)
        return FetchedSeries(
            observations=[Observation(d, v) for d, v in sorted(by_date.items())],
            frequency=frequency,
        )
    raise ValueError(f"Statistics Canada response has no vector v{vector}")
