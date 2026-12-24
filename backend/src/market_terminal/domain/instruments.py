"""One class per asset type, each with the attributes that make sense for it.

    aapl = library.get("AAPL")     # a Stock (services/library.py)
    aapl.name, aapl.currency       # details
    aapl.close, aapl.dividends     # dated values, oldest first
    aapl.latest                    # the newest bar
    aapl.between(start, end).high  # the same attributes over a date range

Data is read from the store on first use and then kept, so get a new object to see newer
data. Nothing here calls a provider. The class follows from the id's prefix. To add a type:
write a class with its `asset_class`, and list it in CLASSES.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime
from functools import cached_property
from typing import ClassVar, Protocol, Self

from market_terminal.domain.models import (
    ActionKind,
    Bar,
    CorporateAction,
    IngestRun,
    Observation,
    Revision,
    SeriesDef,
)


class SeriesReader(Protocol):
    """What these classes need from the store."""

    def observations(
        self, series_id: str, start: date | None = None, end: date | None = None
    ) -> list[Observation]: ...

    def bars(
        self, series_id: str, start: date | None = None, end: date | None = None
    ) -> list[Bar]: ...

    def actions(self, series_id: str) -> list[CorporateAction]: ...

    def revisions(self, series_id: str) -> list[Revision]: ...

    def date_range(self, series_id: str) -> tuple[date | None, date | None]: ...

    def last_run(self, series_id: str, *, status: str | None = None) -> IngestRun | None: ...


class Series:
    """What every series has, whatever its type."""

    asset_class: ClassVar[str] = ""
    #: Names allowed in the registry's `attributes` for this class.
    detail_names: ClassVar[frozenset[str]] = frozenset()

    def __init__(
        self,
        definition: SeriesDef,
        reader: SeriesReader,
        start: date | None = None,
        end: date | None = None,
    ) -> None:
        self._def = definition
        self._reader = reader
        self._start = start
        self._end = end

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.id!r}, {self.name!r})"

    def between(self, start: date | None = None, end: date | None = None) -> Self:
        """The same series limited to these dates (inclusive)."""
        return type(self)(self._def, self._reader, start, end)

    @property
    def id(self) -> str:
        return self._def.series_id

    @property
    def name(self) -> str:
        return self._def.title

    @property
    def source(self) -> str:
        return self._def.source_name

    @property
    def description(self) -> str:
        return self._def.description

    @property
    def frequency(self) -> str:
        return self._def.frequency

    @property
    def unit(self) -> str:
        return self._def.unit

    @cached_property
    def _dates(self) -> tuple[date | None, date | None]:
        return self._reader.date_range(self.id)

    @property
    def first_date(self) -> date | None:
        """First stored date, whatever range this object is limited to."""
        return self._dates[0]

    @property
    def last_date(self) -> date | None:
        """Last stored date, whatever range this object is limited to."""
        return self._dates[1]

    @property
    def as_of(self) -> datetime | None:
        """When the data was last fetched successfully (UTC)."""
        run = self._reader.last_run(self.id, status="ok")
        return run.finished_at if run else None

    def _detail(self, name: str) -> str | None:
        return self._def.attributes.get(name) or None

    def _in_range(self, day: date) -> bool:
        return (self._start is None or day >= self._start) and (
            self._end is None or day <= self._end
        )


class _HasBars(Series):
    """Reads daily bars and turns one field into dated values."""

    @cached_property
    def bars(self) -> list[Bar]:
        return self._reader.bars(self.id, self._start, self._end)

    def _field(self, get: Callable[[Bar], float | None]) -> list[Observation]:
        values = ((b.date, get(b)) for b in self.bars)
        return [Observation(day, value) for day, value in values if value is not None]


class PricedSeries(_HasBars):
    """Anything quoted with daily open, high, low and close."""

    detail_names = frozenset({"exchange"})

    @property
    def ticker(self) -> str:
        return self._def.provider_code

    @property
    def currency(self) -> str:
        return self._def.currency

    @property
    def exchange(self) -> str | None:
        return self._detail("exchange")

    @property
    def open(self) -> list[Observation]:
        return self._field(lambda b: b.open)

    @property
    def high(self) -> list[Observation]:
        return self._field(lambda b: b.high)

    @property
    def low(self) -> list[Observation]:
        return self._field(lambda b: b.low)

    @property
    def close(self) -> list[Observation]:
        """Split-adjusted close, as quoted."""
        return self._field(lambda b: b.close)

    @property
    def adj_close(self) -> list[Observation]:
        """Close adjusted for dividends too (total return), by our own calculation."""
        return self._field(lambda b: b.adj_close)

    @property
    def volume(self) -> list[Observation]:
        return self._field(lambda b: b.volume)

    @property
    def latest(self) -> Bar | None:
        return self.bars[-1] if self.bars else None


class _PaysDividends(PricedSeries):
    @cached_property
    def _actions(self) -> list[CorporateAction]:
        return [a for a in self._reader.actions(self.id) if self._in_range(a.ex_date)]

    def _events(self, kind: ActionKind) -> list[Observation]:
        return [Observation(a.ex_date, a.value) for a in self._actions if a.kind == kind]

    @property
    def dividends(self) -> list[Observation]:
        """Cash per share by ex-date, split-adjusted. Empty if it pays none."""
        return self._events("dividend")

    @property
    def splits(self) -> list[Observation]:
        """New shares per old share, e.g. 4.0 for a 4-for-1 split."""
        return self._events("split")


class Stock(_PaysDividends):
    asset_class = "EQ"
    detail_names = frozenset({"exchange", "sector", "industry"})

    @property
    def sector(self) -> str | None:
        return self._detail("sector")

    @property
    def industry(self) -> str | None:
        return self._detail("industry")


class _PaysCapitalGains(_PaysDividends):
    @property
    def capital_gains(self) -> list[Observation]:
        """Capital gains paid out per share, by ex-date."""
        return self._events("capital_gain")


class Etf(_PaysCapitalGains):
    asset_class = "ETF"


class Fund(_PaysCapitalGains):
    asset_class = "FUND"


class Crypto(PricedSeries):
    asset_class = "CRYPTO"

    @property
    def base_currency(self) -> str:
        """The coin, e.g. "BTC" for BTC-USD."""
        return self.ticker.partition("-")[0]

    @property
    def quote_currency(self) -> str:
        return self.ticker.partition("-")[2] or self.currency


class Index(PricedSeries):
    asset_class = "INDEX"


class Future(PricedSeries):
    asset_class = "FUT"


class FxRate(_HasBars):
    """An exchange rate: units of the quote currency for one unit of the base currency."""

    asset_class = "FX"
    detail_names = frozenset({"exchange"})

    @property
    def _pair(self) -> tuple[str | None, str | None]:
        code = self.id.partition(":")[2].removesuffix("=X")
        if len(code) == 6 and code.isalpha():
            return code[:3], code[3:]
        if len(code) == 3 and code.isalpha():  # Yahoo's short form: CAD=X is USD/CAD
            return "USD", code
        return None, self._def.currency or None

    @property
    def base_currency(self) -> str | None:
        return self._pair[0]

    @property
    def quote_currency(self) -> str | None:
        return self._pair[1]

    @property
    def _is_bars(self) -> bool:
        return self._def.kind == "bars"

    @cached_property
    def rate(self) -> list[Observation]:
        """The daily rate (the close, if the source has several prices a day)."""
        if self._is_bars:
            return self._field(lambda b: b.close)
        return self._reader.observations(self.id, self._start, self._end)

    @property
    def open(self) -> list[Observation] | None:
        """None if the source publishes one value a day; the same goes for high and low."""
        return self._field(lambda b: b.open) if self._is_bars else None

    @property
    def high(self) -> list[Observation] | None:
        return self._field(lambda b: b.high) if self._is_bars else None

    @property
    def low(self) -> list[Observation] | None:
        return self._field(lambda b: b.low) if self._is_bars else None

    @property
    def latest(self) -> Observation | None:
        return self.rate[-1] if self.rate else None


class ValueSeries(Series):
    """One published value per period."""

    detail_names = frozenset({"country"})

    @cached_property
    def values(self) -> list[Observation]:
        return self._reader.observations(self.id, self._start, self._end)

    @property
    def latest(self) -> Observation | None:
        return self.values[-1] if self.values else None

    @property
    def revisions(self) -> list[Revision]:
        """Values the source later changed, as we saw them."""
        return [r for r in self._reader.revisions(self.id) if self._in_range(r.date)]

    @property
    def country(self) -> str | None:
        return self._detail("country")


class InterestRate(ValueSeries):
    asset_class = "RATE"
    detail_names = frozenset({"country", "tenor"})

    @property
    def tenor(self) -> str | None:
        """How long the rate is for, e.g. "10Y" or "Overnight"."""
        return self._detail("tenor")


class EconomicSeries(ValueSeries):
    asset_class = "MACRO"
    detail_names = frozenset({"country", "seasonal_adjustment"})

    @property
    def seasonal_adjustment(self) -> str | None:
        return self._detail("seasonal_adjustment")


CLASSES: dict[str, type[Series]] = {
    c.asset_class: c
    for c in (Stock, Etf, Fund, Crypto, Index, Future, FxRate, InterestRate, EconomicSeries)
}


def class_for(series_id: str) -> type[Series]:
    """The class for an id's prefix. Raises ValueError if there is none."""
    prefix = series_id.partition(":")[0].upper()
    if prefix not in CLASSES:
        raise ValueError(f"{series_id}: unknown asset class {prefix!r}")
    return CLASSES[prefix]


def check_details(definition: SeriesDef) -> None:
    """Raise ValueError if the series has an attribute its class doesn't know."""
    unknown = definition.attributes.keys() - class_for(definition.series_id).detail_names
    if unknown:
        raise ValueError(f"{definition.series_id}: unknown attributes {sorted(unknown)}")
