"""Our own data model. Vendor field names never get past an adapter."""

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Literal, get_args

#: "values": one number per date (rates, macro, FX fixings).
#: "bars": open/high/low/close/volume per date (stocks, ETFs, crypto, indices).
SeriesKind = Literal["values", "bars"]


Frequency = Literal["Daily", "Business daily", "Weekly", "Monthly", "Quarterly", "Annual"]
FREQUENCIES: tuple[Frequency, ...] = get_args(Frequency)

_FREQUENCY_WORDS: dict[str, Frequency] = {
    "d": "Daily",
    "b": "Business daily",
    "business": "Business daily",
    "weekday": "Business daily",
    "w": "Weekly",
    "m": "Monthly",
    "q": "Quarterly",
    "a": "Annual",
    "annually": "Annual",
    "yearly": "Annual",
}


def parse_frequency(raw: str) -> Frequency | Literal[""]:
    """A provider's wording as one of our frequencies, or "" if we don't recognise it."""
    word = raw.strip().lower().replace("_", " ").replace("-", " ")
    for known in FREQUENCIES:
        if word == known.lower():
            return known
    return _FREQUENCY_WORDS.get(word, "")


@dataclass(frozen=True)
class Observation:
    date: date
    value: float


@dataclass(frozen=True)
class Revision:
    """A value the provider later changed. Times are when we saw it, not release dates."""

    date: date
    old_value: float
    fetched_at: datetime  # UTC
    replaced_at: datetime  # UTC


@dataclass(frozen=True)
class Bar:
    """One daily bar.

    open/high/low/close are split-adjusted (as quoted, what candles show).
    adj_close is also dividend-adjusted (total return, what comparisons use). From a provider
    it is the provider's figure; from the store it is our own (domain/adjust.py).
    """

    date: date
    open: float
    high: float
    low: float
    close: float
    adj_close: float
    volume: float | None = None


@dataclass(frozen=True)
class SymbolDetails:
    """Descriptive details of a ticker. Empty where the provider has none."""

    description: str = ""
    sector: str = ""
    industry: str = ""


ActionKind = Literal["dividend", "capital_gain", "split"]


@dataclass(frozen=True)
class CorporateAction:
    """A dividend or capital gain (cash per share, split-adjusted, in the price's currency)
    or a split (new shares per old share, e.g. 4.0)."""

    ex_date: date
    kind: ActionKind
    value: float


@dataclass(frozen=True)
class FetchedSeries:
    """What a provider returns for one series: data plus whatever metadata it publishes.

    A "values" provider fills `observations`; a "bars" provider fills `bars`.
    """

    observations: list[Observation] = field(default_factory=list)
    bars: list[Bar] = field(default_factory=list)
    #: Dividends, capital gains and splits within the dates of `bars`.
    actions: list[CorporateAction] = field(default_factory=list)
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
    source_name: str = ""  # who supplies it, for people, e.g. "Bank of Canada"
    #: Details only this asset class has, e.g. {"sector": "Technology"}; see instruments.py.
    attributes: dict[str, str] = field(default_factory=dict)

    @property
    def asset_class(self) -> str:
        """The id's prefix, e.g. "EQ". Derived, so an id and its class can't disagree."""
        return self.series_id.partition(":")[0]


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
class FeedDef:
    """A news feed to follow: one line of the feeds file."""

    url: str
    #: Shown as the source of its items, e.g. "WSJ Markets". Empty: use the feed's title.
    label: str = ""


@dataclass(frozen=True)
class NewsItem:
    """One headline from a feed."""

    #: Stable id derived from the article link (or guid), so the same story seen again,
    #: or in two feeds, is stored once.
    item_id: str
    title: str
    link: str  # http(s) only; adapters drop anything else
    #: Publisher named by the item itself (e.g. Google News results), else empty.
    source: str = ""
    summary: str = ""
    published_at: datetime | None = None  # UTC; None if the feed gives no date


@dataclass(frozen=True)
class FetchedFeed:
    title: str
    items: list[NewsItem] = field(default_factory=list)


@dataclass(frozen=True)
class IngestRun:
    series_id: str
    started_at: datetime  # UTC
    finished_at: datetime  # UTC
    status: str  # "ok" | "error"
    rows: int
    error: str | None = None


# -- flights (FLY) ----------------------------------------------------------------------


@dataclass(frozen=True)
class BBox:
    """A latitude/longitude box in degrees. lon_min > lon_max never happens: callers split or
    widen boxes that cross the antimeridian."""

    lat_min: float
    lon_min: float
    lat_max: float
    lon_max: float

    @property
    def area(self) -> float:
        """Square degrees, the unit OpenSky prices requests in."""
        return (self.lat_max - self.lat_min) * (self.lon_max - self.lon_min)


@dataclass(frozen=True)
class FlightState:
    """One aircraft's last reported state. SI units: metres, m/s, degrees from north."""

    icao24: str
    callsign: str
    origin_country: str
    lon: float
    lat: float
    baro_altitude: float | None
    geo_altitude: float | None
    on_ground: bool
    velocity: float | None
    true_track: float | None
    vertical_rate: float | None
    squawk: str | None
    #: Unix seconds of the last position update and of the last message of any kind.
    time_position: int | None
    last_contact: int
    #: Emitter category (0 unknown, 1 no info, 2-7 light..heavy/high-performance, 8 rotorcraft,
    #: 9+ gliders, balloons, drones, ground vehicles...). None if the source doesn't say.
    category: int | None


@dataclass(frozen=True)
class FlightSnapshot:
    #: Unix seconds the states are valid for.
    time: int
    states: list[FlightState]
    #: Requests the source still allows today, if it says.
    credits_remaining: int | None


@dataclass(frozen=True)
class Airport:
    icao: str | None
    iata: str | None
    name: str
    city: str | None
    country: str | None
    lat: float | None
    lon: float | None
    #: IANA time zone, e.g. "America/Toronto", when the source gives it.
    timezone: str | None = None


@dataclass(frozen=True)
class LocalTime:
    """An instant in UTC, and the same instant written in the airport's local time
    (ISO 8601 with offset, e.g. "2026-12-22T18:00-05:00")."""

    utc: datetime
    local: str | None


@dataclass(frozen=True)
class LegTimes:
    """One end of a flight (departure or arrival)."""

    scheduled: LocalTime | None = None
    #: The airline's latest estimate, or the actual gate time once it happened.
    revised: LocalTime | None = None
    #: Actual wheels-off (departure) or touchdown (arrival).
    runway: LocalTime | None = None
    #: The source's own prediction (arrival).
    predicted: LocalTime | None = None
    terminal: str | None = None
    gate: str | None = None


@dataclass(frozen=True)
class FlightRoute:
    callsign: str
    source: str
    origin: Airport | None
    destination: Airport | None
    #: IATA flight number as printed on boards, e.g. "AC 871".
    flight_number: str | None = None
    airline: str | None = None
    aircraft_model: str | None = None
    registration: str | None = None
    #: The source's status word, e.g. "EnRoute", "Landed", "Delayed".
    status: str | None = None
    departure: LegTimes | None = None
    arrival: LegTimes | None = None
