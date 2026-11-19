"""Our own data model. Vendor field names never get past an adapter."""

from dataclasses import dataclass
from datetime import date, datetime


@dataclass(frozen=True)
class Observation:
    date: date
    value: float


@dataclass(frozen=True)
class FetchedSeries:
    """What a provider returns for one series: values plus whatever metadata it publishes."""

    observations: list[Observation]
    title: str = ""
    description: str = ""
    unit: str = ""
    frequency: str = ""


@dataclass(frozen=True)
class SeriesDef:
    """A row of the series registry: our id mapped to a provider and its code."""

    series_id: str  # ours, provider-independent, CLASS:CODE, e.g. "FX:USDCAD"
    provider: str  # adapter name, e.g. "boc"
    provider_code: str  # the provider's own id, e.g. "FXUSDCAD"
    title: str
    unit: str = ""
    frequency: str = ""
    description: str = ""


@dataclass(frozen=True)
class IngestRun:
    series_id: str
    started_at: datetime  # UTC
    finished_at: datetime  # UTC
    status: str  # "ok" | "error"
    rows: int
    error: str | None = None
