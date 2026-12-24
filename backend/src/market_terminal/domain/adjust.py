"""Dividend-adjusted close (total return), calculated from stored dividends.

For each payout, every earlier close is multiplied by `1 - payout / previous close`, where
the previous close is the last one before the ex-date. The newest close is never changed.

Splits are not applied: the closes and payouts we store are already split-adjusted, so
applying them again would count them twice.
"""

from __future__ import annotations

import logging
from bisect import bisect_left
from collections.abc import Sequence
from datetime import date
from itertools import pairwise

from market_terminal.domain.models import Bar, CorporateAction

log = logging.getLogger(__name__)

#: Share of a fund's payouts that must look double-counted before we treat them all so.
DOUBLE_COUNTED_SHARE = 2 / 3


def _gains_are_in_dividends(
    bars: Sequence[Bar], dividends: dict[date, float], gains: dict[date, float]
) -> bool:
    """Whether the source already added capital gains to the dividend. Yahoo does this for
    some funds. The price drop on the ex-date tells: it is about the size of the true payout.
    Same test as yfinance's `_repair_capital_gains`."""
    dates = [b.date for b in bars]
    moves = [
        abs(b.close / a.close - 1)
        for a, b in pairwise(bars)
        if a.close > 0 and b.date not in dividends and b.date not in gains
    ]
    usual_move = sum(moves) / len(moves) if moves else 0.0
    votes: list[bool] = []
    for day, gain in gains.items():
        dividend = dividends.get(day, 0.0)
        i = bisect_left(dates, day)
        if dividend < gain or i == 0 or i == len(bars) or bars[i - 1].close <= 0:
            continue  # too small to include the gain, or no prices around it
        before = bars[i - 1].close
        drop = (before - bars[i].close) / before - usual_move
        votes.append(abs(drop - dividend / before) < abs(drop - (dividend + gain) / before))
    return bool(votes) and sum(votes) / len(votes) >= DOUBLE_COUNTED_SHARE


def payouts(bars: Sequence[Bar], actions: Sequence[CorporateAction]) -> dict[date, float]:
    """Cash paid per share by ex-date: dividends plus capital gains, each counted once."""
    dividends = {a.ex_date: a.value for a in actions if a.kind == "dividend"}
    gains = {a.ex_date: a.value for a in actions if a.kind == "capital_gain"}
    included = bool(gains) and _gains_are_in_dividends(bars, dividends, gains)
    total = dict(dividends)
    for day, gain in gains.items():
        dividend = dividends.get(day, 0.0)
        if not (included and dividend >= gain):
            total[day] = dividend + gain
    return total


def adjusted_closes(bars: Sequence[Bar], actions: Sequence[CorporateAction]) -> list[float]:
    """The adjusted close of each bar. `bars` must be sorted and reach the newest one, or
    later payouts would be missed."""
    dates = [b.date for b in bars]
    factors = [1.0] * len(bars)  # factors[i] applies to every bar before i
    for day, amount in payouts(bars, actions).items():
        i = bisect_left(dates, day)  # first bar on or after the ex-date
        if i == 0 or i == len(bars) or amount <= 0:
            continue  # nothing before it, or it hasn't happened yet
        before = bars[i - 1].close
        if amount >= before:
            log.warning("ignored payout of %s on %s: not below the close %s", amount, day, before)
            continue
        factors[i] *= 1 - amount / before
    result = [0.0] * len(bars)
    factor = 1.0
    for i in range(len(bars) - 1, -1, -1):
        result[i] = bars[i].close * factor
        factor *= factors[i]
    return result


def worst_difference(
    bars: Sequence[Bar], actions: Sequence[CorporateAction]
) -> tuple[date, float] | None:
    """Where our adjusted close differs most from the provider's (`Bar.adj_close` as
    fetched), as (date, relative difference). None without bars."""
    worst: tuple[date, float] | None = None
    for bar, ours in zip(bars, adjusted_closes(bars, actions), strict=True):
        if bar.adj_close <= 0:
            continue
        difference = abs(ours / bar.adj_close - 1)
        if worst is None or difference > worst[1]:
            worst = (bar.date, difference)
    return worst
