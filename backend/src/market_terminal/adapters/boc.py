"""Bank of Canada Valet API (https://www.bankofcanada.ca/valet/docs). Free, no key.

Response shape (observations endpoint):
    {"seriesDetail": {"FXUSDCAD": {"label": ..., "description": ...,
                                   "metadata": {"unit": ..., "frequency": ...}}},
     "observations": [{"d": "2026-11-18", "FXUSDCAD": {"v": "1.4326"}}, ...]}
Values are strings and may be blank (e.g. holidays in some series).
"""

from __future__ import annotations

from datetime import date
from typing import Any

import httpx

from market_terminal.domain.models import FetchedSeries, Observation

VALET_URL = "https://www.bankofcanada.ca/valet"
TIMEOUT_S = 30


class BankOfCanada:
    name = "boc"
    source_label = "Bank of Canada"

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=TIMEOUT_S)

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        params = {"start_date": start.isoformat()} if start else {}
        response = self._client.get(f"{VALET_URL}/observations/{code}/json", params=params)
        response.raise_for_status()
        return parse_observations(response.json(), code)


def _parse_date(raw: str) -> date:
    # Monthly series may use "YYYY-MM"; treat them as the first of the month.
    return date.fromisoformat(raw if len(raw) > 7 else f"{raw}-01")


def parse_observations(payload: dict[str, Any], code: str) -> FetchedSeries:
    detail = payload.get("seriesDetail", {}).get(code, {})
    metadata = detail.get("metadata") or {}

    observations: list[Observation] = []
    for row in payload.get("observations", []):
        cell = row.get(code)
        raw = cell.get("v") if isinstance(cell, dict) else None
        if raw in (None, ""):
            continue
        observations.append(Observation(date=_parse_date(row["d"]), value=float(raw)))
    observations.sort(key=lambda o: o.date)

    return FetchedSeries(
        observations=observations,
        title=detail.get("label", ""),
        description=detail.get("description", ""),
        unit=metadata.get("unit", ""),
        frequency=metadata.get("frequency", ""),
    )
