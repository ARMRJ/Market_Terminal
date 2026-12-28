"""A custom benchmark: a mix of securities held at fixed weights and rebalanced on a
schedule, dividends reinvested, in the account currency."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Literal, get_args

from market_terminal.domain.models import Observation
from market_terminal.portfolio.history import Carried
from market_terminal.portfolio.performance import Level

Rebalance = Literal["monthly", "quarterly", "yearly"]
REBALANCES: tuple[Rebalance, ...] = get_args(Rebalance)

WEIGHT_TOLERANCE = 0.01


@dataclass(frozen=True)
class Component:
    symbol: str
    #: Percent; a benchmark's weights add to 100.
    weight: float


@dataclass(frozen=True)
class Benchmark:
    name: str
    components: tuple[Component, ...]
    rebalance: Rebalance
    #: When this version was saved. Results before it were known when it was chosen.
    saved_at: datetime


def check(components: Sequence[Component]) -> str | None:
    """Why this mix can't be used, or None."""
    if not components:
        return "Add at least one ticker"
    symbols = [c.symbol for c in components]
    if len(set(symbols)) < len(symbols):
        return "A ticker is listed twice"
    if not all(symbols):
        return "A row has no ticker"
    if not all(c.weight > 0 for c in components):  # also catches NaN
        return "Every weight must be above zero"
    total = sum(c.weight for c in components)
    if round(abs(total - 100), 6) > WEIGHT_TOLERANCE:  # three times 33.33 is fine
        return f"Weights add to {total:g}%, not 100%"
    return None


def _slot(day: date, rebalance: Rebalance) -> tuple[int, int]:
    if rebalance == "yearly":
        return day.year, 0
    if rebalance == "quarterly":
        return day.year, (day.month - 1) // 3
    return day.year, day.month


@dataclass(frozen=True)
class Prices:
    #: Dividend-adjusted closes, oldest first, all above zero.
    closes: Sequence[Observation]
    #: Account currency per unit of the price's currency. None: same currency.
    fx: Sequence[Observation] | None = None

    @property
    def first(self) -> date | None:
        """First day with both a price and a rate."""
        if not self.closes or (self.fx is not None and not self.fx):
            return None
        return max(self.closes[0].date, self.fx[0].date) if self.fx else self.closes[0].date

    @property
    def rate_starts_later(self) -> bool:
        """Whether `first` is the first day of the exchange rate rather than of the price."""
        return bool(self.closes and self.fx and self.fx[0].date > self.closes[0].date)


def benchmark_levels(
    parts: Sequence[tuple[Component, Prices]], rebalance: Rebalance, dates: Sequence[date]
) -> list[Level]:
    """Growth of 100 on `dates` (sorted), from the first one on which every component has a
    price. Weights are reset at the last close of each month, quarter or year."""
    firsts = [p.first for _, p in parts]
    if not parts or any(f is None for f in firsts):
        return []
    begin = max(f for f in firsts if f is not None)
    dates = [d for d in dates if d >= begin]
    whole = sum(c.weight for c, _ in parts)
    carried = [
        (c.weight / whole, Carried(p.closes), Carried(p.fx) if p.fx is not None else None)
        for c, p in parts
    ]
    out: list[Level] = []
    holdings: list[float] = []
    before: list[float] = []
    for i, day in enumerate(dates):
        prices: list[float] = []
        for _, closes, fx in carried:
            close, rate = closes.at(day), fx.at(day) if fx else 1.0
            assert close is not None and rate is not None  # `begin` guarantees it
            prices.append(close * rate)
        if i == 0:
            holdings = [100 * weight for weight, _, _ in carried]
        else:
            if _slot(day, rebalance) != _slot(dates[i - 1], rebalance):
                total = sum(holdings)
                holdings = [total * weight for weight, _, _ in carried]
            holdings = [h * p / b for h, p, b in zip(holdings, prices, before, strict=True)]
        before = prices
        out.append(Level(day, sum(holdings)))
    return out
