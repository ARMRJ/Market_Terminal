"""Interfaces the edges plug into. Adapters implement these; the core depends only on them."""

from datetime import date
from typing import Protocol

from market_terminal.domain.models import FetchedSeries


class SeriesProvider(Protocol):
    """A source of time series (Bank of Canada, ECB, StatCan, a market data vendor, ...)."""

    #: Adapter name used in the series registry, e.g. "boc".
    name: str
    #: Shown to the user next to every value, e.g. "Bank of Canada".
    source_label: str

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        """Observations for the provider's series `code`, from `start` (all history if None)."""
        ...
