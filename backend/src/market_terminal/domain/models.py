"""Our own data model. Vendor field names never get past an adapter."""

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Literal

#: "values": one number per date (rates, macro, FX fixings).
#: "bars": open/high/low/close/volume per date (stocks, ETFs, crypto, indices).
SeriesKind = Literal["values", "bars"]


@dataclass(frozen=True)
class Observation:
    date: date
    value: float


@dataclass(frozen=True)
class Bar:
    """One daily bar.

    open/high/low/close are split-adjusted (as quoted, what candles show).
    adj_close is also dividend-adjusted (total return, what comparisons use).
    """

    date: date
    open: float
    high: float
    low: float
    close: float
    adj_close: float
    volume: float | None = None


@dataclass(frozen=True)
class FetchedSeries:
    """What a provider returns for one series: data plus whatever metadata it publishes.

    A "values" provider fills `observations`; a "bars" provider fills `bars`.
    """

    observations: list[Observation] = field(default_factory=list)
    bars: list[Bar] = field(default_factory=list)
    title: str = ""
    description: str = ""
    unit: str = ""
    frequency: str = ""


@dataclass(frozen=True)
class SeriesDef:
    """A row of the series registry: our id mapped to a provider and its code."""

    series_id: str  # ours, provider-independent, CLASS:CODE, e.g. "FX:USDCAD", "EQ:AAPL"
    provider: str  # adapter name, e.g. "boc", "yfinance"
    provider_code: str  # the provider's own id, e.g. "FXUSDCAD", "AAPL"
    title: str
    unit: str = ""
    frequency: str = ""
    description: str = ""
    kind: SeriesKind = "values"
    currency: str = ""


@dataclass(frozen=True)
class SymbolInfo:
    """What a provider knows about a ticker, used to register it on first use."""

    symbol: str  # provider's code, e.g. "RY.TO"
    asset_class: str  # our class prefix: EQ, ETF, CRYPTO, INDEX, FX, FUT, FUND
    title: str
    currency: str = ""
    exchange: str = ""

    @property
    def series_id(self) -> str:
        return f"{self.asset_class}:{self.symbol.upper()}"


@dataclass(frozen=True)
class IngestRun:
    series_id: str
    started_at: datetime  # UTC
    finished_at: datetime  # UTC
    status: str  # "ok" | "error"
    rows: int
    error: str | None = None
