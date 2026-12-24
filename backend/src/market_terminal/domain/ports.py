"""Interfaces the edges plug into. Adapters implement these; the core depends only on them."""

from datetime import date
from typing import Protocol, runtime_checkable

from market_terminal.domain.models import (
    BBox,
    FetchedFeed,
    FetchedSeries,
    FlightRoute,
    FlightSnapshot,
    SymbolDetails,
    SymbolInfo,
)


class SeriesProvider(Protocol):
    """A source of time series (Bank of Canada, ECB, StatCan, a market data vendor, ...)."""

    #: Adapter name used in the series registry, e.g. "boc".
    name: str
    #: Shown to the user next to every value, e.g. "Bank of Canada".
    source_label: str

    def fetch(self, code: str, start: date | None = None) -> FetchedSeries:
        """Data for the provider's series `code`, from `start` (all history if None)."""
        ...


class UnsupportedSymbolError(ValueError):
    """The provider knows the symbol, but it is a type we don't support (e.g. an option)."""


@runtime_checkable
class SymbolLookup(Protocol):
    """A provider that can register arbitrary tickers on demand (e.g. yfinance)."""

    name: str
    source_label: str

    def lookup(self, symbol: str) -> SymbolInfo | None:
        """Details for `symbol`, or None if the provider doesn't know it. Raises
        UnsupportedSymbolError if it is a type of instrument we have no class for."""
        ...


@runtime_checkable
class DetailsLookup(Protocol):
    """A provider that can describe a ticker (company summary, sector). A separate, slower
    request, so it is made only with full history downloads."""

    def details(self, code: str) -> SymbolDetails: ...


class NewsProvider(Protocol):
    """A source of headlines (RSS/Atom feeds; a news API later)."""

    name: str

    def fetch_feed(self, url: str) -> FetchedFeed:
        """The feed's current items. Raises if it can't be fetched or parsed."""
        ...


class RateLimitedError(Exception):
    """The source refused the request for now; retry after `retry_after` seconds."""

    def __init__(self, retry_after: float, message: str = "Rate limited") -> None:
        super().__init__(message)
        self.retry_after = retry_after


class FlightSource(Protocol):
    """Live aircraft positions (OpenSky Network, ...)."""

    #: Shown to the user, e.g. "OpenSky Network".
    source_label: str

    @property
    def min_interval(self) -> float:
        """Shortest useful time between two requests, in seconds (the data resolution)."""
        ...

    def states(self, bbox: BBox | None) -> FlightSnapshot:
        """Aircraft inside `bbox`, or everywhere if None. Raises RateLimitedError."""
        ...


class RouteSource(Protocol):
    """Where a flight is going, and when (AeroDataBox, adsbdb, ...)."""

    source_label: str
    #: Whether answers include departure and arrival times, not just the route.
    has_times: bool

    def route(self, callsign: str, icao24: str) -> FlightRoute | None:
        """The flight `callsign` (as broadcast, e.g. "ACA871") flown by aircraft `icao24`,
        or None if the source doesn't know it. Raises RateLimitedError."""
        ...
