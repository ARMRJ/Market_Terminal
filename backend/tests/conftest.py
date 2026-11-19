import json
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from market_terminal.domain.models import FetchedSeries, Observation

FIXTURES = Path(__file__).parent / "fixtures"


def load_fixture(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / name).read_text())


class FakeProvider:
    """Stands in for a real adapter: serves given observations and records calls."""

    name = "boc"
    source_label = "Bank of Canada"

    def __init__(self, observations: list[Observation] | None = None) -> None:
        self.observations = observations or []
        self.calls: list[tuple[str, date | None]] = []
        self.error: Exception | None = None

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        self.calls.append((code, start))
        if self.error:
            raise self.error
        return FetchedSeries(
            observations=[o for o in self.observations if start is None or o.date >= start],
            unit="Canadian dollars per US dollar",
            frequency="Business daily",
        )


@pytest.fixture
def fake_provider() -> FakeProvider:
    return FakeProvider(
        [
            Observation(date(2026, 11, 16), 1.4298),
            Observation(date(2026, 11, 17), 1.4291),
            Observation(date(2026, 11, 18), 1.4326),
        ]
    )
