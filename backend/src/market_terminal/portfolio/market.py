"""Stored market data for the portfolio calculations: closes, payouts and exchange rates."""

from __future__ import annotations

from dataclasses import dataclass

from market_terminal.domain.adjust import payouts
from market_terminal.domain.models import Bar, Observation, SeriesDef
from market_terminal.portfolio.benchmark import Prices
from market_terminal.portfolio.history import Quotes
from market_terminal.store import AmbiguousSymbolError, SeriesStore


def _find(store: SeriesStore, query: str) -> SeriesDef | None:
    try:
        return store.resolve(query)
    except AmbiguousSymbolError:
        return None


class Rates:
    """Exchange rates into the account currency, each read once."""

    def __init__(self, store: SeriesStore, currency: str) -> None:
        self._store = store
        self._currency = currency
        self._rates: dict[str, list[Observation]] = {}
        self.needed: set[str] = set()

    def into(self, currency: str) -> list[Observation] | None:
        """None if it is the account currency; empty if we have no rate."""
        if not currency or currency == self._currency:
            return None
        self.needed.add(f"{currency}{self._currency}")
        if currency not in self._rates:
            self._rates[currency] = self._read(currency)
        return self._rates[currency]

    def _read(self, currency: str) -> list[Observation]:
        for query, inverse in (
            (f"FX:{currency}{self._currency}", False),
            (f"FX:{self._currency}{currency}", True),
        ):
            series = _find(self._store, query)
            if series is None:
                continue
            if series.kind == "bars":
                rows = [Observation(b.date, b.close) for b in self._store.bars(series.series_id)]
            else:
                rows = self._store.observations(series.series_id)
            if rows:
                return [
                    Observation(o.date, 1 / o.value if inverse else o.value)
                    for o in rows
                    if o.value > 0
                ]
        return []


@dataclass
class Market:
    """Stored data of one ticker."""

    series: SeriesDef | None
    #: As stored, bad ones included, for the price checks.
    bars: list[Bar]
    #: What the calculations use. A close of zero or below is left out, so that the last good
    #: one is carried over it.
    quotes: Quotes

    @property
    def total_return(self) -> Prices:
        """Dividend-adjusted closes, with the exchange rate. Unusable ones are left out too."""
        closes = [Observation(b.date, b.adj_close) for b in self.bars if b.adj_close > 0]
        return Prices(closes, self.quotes.fx)


def market(store: SeriesStore, ticker: str, rates: Rates) -> Market:
    series = _find(store, ticker)
    if series is None:
        return Market(None, [], Quotes())
    bars = store.bars(series.series_id)
    return Market(
        series,
        bars,
        Quotes(
            closes=[Observation(b.date, b.close) for b in bars if b.close > 0],
            fx=rates.into(series.currency),
            payouts=payouts(bars, store.actions(series.series_id)),
        ),
    )
