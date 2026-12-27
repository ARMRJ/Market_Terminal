"""Problems in stored prices that would distort a return: gaps, stale or impossible values,
one-day spikes, and trades far from the market price (often a wrong ticker or currency)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date, timedelta
from itertools import pairwise

from market_terminal.domain.models import Bar
from market_terminal.portfolio.models import Transaction

#: Longer than any run of holidays and weekends.
MAX_GAP = timedelta(days=7)
SPIKE = 0.25
REVERSED = 0.05
#: How far outside the day's range a trade may be (odd lots, after-hours prices).
TRADE_MARGIN = 0.03


def price_problems(bars: Sequence[Bar], start: date, end: date) -> list[str]:
    """What looks wrong between `start` and `end`, the days a price is needed."""
    if not bars:
        return ["no market prices"]
    out: list[str] = []
    if bars[0].date > start + MAX_GAP:
        out.append(f"no market prices before {bars[0].date}")
    if bars[-1].date < end - MAX_GAP:
        out.append(f"no market prices after {bars[-1].date}")
    used = [b for b in bars if start - MAX_GAP <= b.date <= end]
    for a, b in pairwise(used):
        if b.date - a.date > MAX_GAP:
            out.append(f"no market prices between {a.date} and {b.date}")
    out += [f"price of {b.close:g} on {b.date}" for b in used if b.close <= 0]
    for a, b, c in zip(used, used[1:], used[2:], strict=False):
        if min(a.close, b.close, c.close) <= 0:
            continue
        if abs(b.close / a.close - 1) > SPIKE and abs(c.close / a.close - 1) < REVERSED:
            out.append(f"one-day jump of {b.close / a.close - 1:+.0%} on {b.date}, then back")
    return out


def trade_problems(trades: Sequence[Transaction], bars: Sequence[Bar], currency: str) -> list[str]:
    """Trades (on today's split basis) whose price doesn't fit the ticker that prices them."""
    by_date = {b.date: b for b in bars}
    out: list[str] = []
    for t in trades:
        bar = by_date.get(t.trade_date)
        if t.kind not in ("buy", "sell") or not t.price or bar is None:
            continue
        if t.price_currency != currency:
            out.append(f"traded in {t.price_currency} but priced in {currency}")
            break
        if not bar.low * (1 - TRADE_MARGIN) <= t.price <= bar.high * (1 + TRADE_MARGIN):
            out.append(
                f"traded at {t.price:.2f} on {t.trade_date}, when the market was "
                f"{bar.low:.2f} to {bar.high:.2f}: check the ticker"
            )
    return out
