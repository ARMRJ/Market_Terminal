"""Returns from a daily history. Pure calculations; the method is in docs/adr/0010.

Two different questions, never mixed:
- time-weighted return (TWR): how the investments did, whatever the size and timing of
  deposits. This is what compares with a benchmark.
- money-weighted return (MWR): how the user's own money did. Compared with putting the same
  deposits into the benchmark on the same days.
"""

from __future__ import annotations

from bisect import bisect_right
from calendar import monthrange
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta

from market_terminal.portfolio.history import ACCOUNT, CENT, Day, Gain

#: Periods longer than this are shown per year.
YEAR_DAYS = 366

PERIODS = ("1M", "3M", "YTD", "1Y", "3Y", "START")
#: Share of the account left, after a withdrawal or a fee, below which it counts as emptied.
REMNANT = 0.01
_MONTHS = {"1M": 1, "3M": 3, "1Y": 12, "3Y": 36}


@dataclass(frozen=True)
class Level:
    """An index of growth at a day's close."""

    date: date
    value: float


def months_before(day: date, months: int) -> date:
    y, m = divmod(day.year * 12 + day.month - 1 - months, 12)
    return date(y, m + 1, min(day.day, monthrange(y, m + 1)[1]))


def bases(days: Sequence[Day]) -> list[float]:
    """The money each day's return is measured on: the previous value plus the day's deposits.
    Deposits count from the start of the day and withdrawals at its end, so money added today
    shares today's gain or loss instead of distorting it.

    0 on days that have no meaningful return: with nothing in the account, or only the crumbs
    of one that was emptied, until the next deposit. A fee that takes the last $5 empties it
    too; it isn't a loss of 100%. (Prices can't do that: a price of 0 is never used.)"""
    out: list[float] = []
    previous, emptied = 0.0, False
    for day in days:
        emptied = emptied and day.deposits < CENT
        base = previous + day.deposits
        kept = day.value + day.withdrawals
        if kept < REMNANT * base:
            emptied = True
        out.append(base if base >= CENT and not emptied else 0.0)
        if day.withdrawals and day.value < REMNANT * kept:
            emptied = True
        previous = day.value
    return out


def daily_return(day: Day, base: float) -> float:
    return (day.value + day.withdrawals) / base - 1 if base else 0.0


def growth(days: Sequence[Day]) -> list[Level]:
    """Growth of 100, starting the day before the first one."""
    if not days:
        return []
    level = 100.0
    out = [Level(days[0].date - timedelta(days=1), level)]
    for day, base in zip(days, bases(days), strict=True):
        level *= 1 + daily_return(day, base)
        out.append(Level(day.date, level))
    return out


def level_at(levels: Sequence[Level], day: date) -> Level | None:
    """The last level on or before `day`."""
    i = bisect_right(levels, day, key=lambda x: x.date)
    return levels[i - 1] if i else None


def period_start(period: str, first: date, end: date) -> date | None:
    """The day whose close a period is measured from; None if the history is too short.
    `first`: the day before the first transaction."""
    if period == "START":
        return first
    year_end = date(end.year - 1, 12, 31)
    start = year_end if period == "YTD" else months_before(end, _MONTHS[period])
    return start if start >= first else None


def annualize(total: float, days: int) -> float:
    """A return per year if the period is longer than a year, else unchanged."""
    if days <= YEAR_DAYS or total <= -1:
        return total
    return (1 + total) ** (365 / days) - 1


def money_weighted(
    start_value: float,
    flows: Sequence[tuple[date, float]],
    end_value: float,
    start: date,
    end: date,
) -> float | None:
    """The constant rate that turns the start value and the flows (+ in, - out) into the end
    value: over the period, or per year if longer than one. None if there isn't one. As in
    `bases`, money comes in at the start of its day and goes out at the end."""
    span = (end - start).days
    if span <= 0:
        return None
    terms = [(start_value, 1.0)] + [
        (amount, min((end - day).days + (amount > 0), span) / span) for day, amount in flows
    ]
    if not any(amount > 0 for amount, _ in terms):
        return None

    def miss(g: float) -> float:
        return sum(amount * g**share for amount, share in terms) - end_value

    low, high = 1e-9, 1.0
    while miss(high) < 0:
        high *= 2
        if high > 1e9:
            return None
    if miss(low) > 0:
        return None
    for _ in range(200):
        mid = (low + high) / 2
        if miss(mid) < 0:
            low = mid
        else:
            high = mid
    return annualize((low + high) / 2 - 1, span)


def worst_drawdown(levels: Sequence[Level]) -> float:
    """The largest fall from an earlier peak, as a negative fraction (0 if none)."""
    peak, worst = 0.0, 0.0
    for x in levels:
        peak = max(peak, x.value)
        worst = min(worst, x.value / peak - 1 if peak else 0.0)
    return worst


@dataclass
class Contribution:
    symbol: str
    gain: Gain = field(default_factory=Gain)
    #: Share of the period's time-weighted return. These add up to it exactly.
    contribution: float = 0.0


def contributions(days: Sequence[Day], start: date) -> list[Contribution]:
    """What each holding added after `start`, largest first. Each day's gain is a share of
    that day's starting value, then grows with the portfolio's return up to that day, which
    is what makes the parts add up to the linked return."""
    rows: dict[str, Contribution] = {}
    grown = 1.0
    for day, base in zip(days, bases(days), strict=True):
        if day.date > start:
            for symbol, gain in day.gains.items():
                row = rows.setdefault(symbol, Contribution(symbol))
                row.gain.add(gain)
                if base:
                    row.contribution += grown * gain.total / base
            grown *= 1 + daily_return(day, base)
    moved = [
        r
        for r in rows.values()
        if max(abs(r.gain.price), abs(r.gain.currency), abs(r.gain.income)) >= 0.005
        or abs(r.contribution) >= 1e-6
    ]
    return sorted(moved, key=lambda r: (r.symbol == ACCOUNT, -r.contribution))


def _flows(days: Sequence[Day]) -> list[tuple[date, float]]:
    into = [(d.date, d.deposits) for d in days if d.deposits]
    return into + [(d.date, -d.withdrawals) for d in days if d.withdrawals]


@dataclass(frozen=True)
class SameDeposits:
    """The portfolio's own deposits and withdrawals, put into the benchmark instead."""

    end_value: float
    money_weighted: float | None


def same_deposits(
    start_value: float, days: Sequence[Day], benchmark: Sequence[Level], start: date
) -> SameDeposits | None:
    """None if the benchmark doesn't reach back to `start`."""
    base = level_at(benchmark, start)
    if base is None or not days:
        return None
    value, level = start_value, base.value
    for day in days:
        now = level_at(benchmark, day.date)
        assert now is not None
        value = (value + day.deposits) * now.value / level - day.withdrawals
        level = now.value
    rate = money_weighted(start_value, _flows(days), value, start, days[-1].date)
    return SameDeposits(value, rate)


@dataclass
class PeriodResult:
    period: str
    #: Measured from this day's close.
    start: date
    end: date
    #: Longer than a year: returns are per year.
    annualized: bool
    portfolio: float
    benchmark: float | None
    money_weighted: float | None
    benchmark_money_weighted: float | None
    start_value: float
    net_deposits: float
    end_value: float
    #: Where the same deposits would be in the benchmark.
    benchmark_end_value: float | None
    drawdown: float
    benchmark_drawdown: float | None
    contributions: list[Contribution]


def _span(levels: Sequence[Level], start: date) -> list[Level]:
    base = level_at(levels, start)
    return [base, *(x for x in levels if x.date > start)] if base else []


def period_result(
    period: str, days: Sequence[Day], levels: Sequence[Level], benchmark: Sequence[Level]
) -> PeriodResult | None:
    """One row of the return table; None if the history doesn't cover the period."""
    if not days:
        return None
    end = days[-1].date
    start = period_start(period, levels[0].date, end)
    if start is None or start >= end:
        return None
    inside = [d for d in days if d.date > start]
    before = [d for d in days if d.date <= start]
    if not inside:
        return None
    start_value = before[-1].value if before else 0.0
    span = _span(levels, start)
    other = _span(benchmark, start)
    length = (end - start).days
    flows = _flows(inside)
    same = same_deposits(start_value, inside, benchmark, start)
    return PeriodResult(
        period=period,
        start=start,
        end=end,
        annualized=length > YEAR_DAYS,
        portfolio=annualize(span[-1].value / span[0].value - 1, length),
        benchmark=annualize(other[-1].value / other[0].value - 1, length) if other else None,
        money_weighted=money_weighted(start_value, flows, inside[-1].value, start, end),
        benchmark_money_weighted=same.money_weighted if same else None,
        start_value=start_value,
        net_deposits=sum(amount for _, amount in flows),
        end_value=inside[-1].value,
        benchmark_end_value=same.end_value if same else None,
        drawdown=worst_drawdown(span),
        benchmark_drawdown=worst_drawdown(other) if other else None,
        contributions=contributions(days, start),
    )


@dataclass(frozen=True)
class MonthResult:
    year: int
    month: int
    portfolio: float
    benchmark: float | None
    #: The first or last month of the history, not covered in full.
    partial: bool


def monthly(levels: Sequence[Level], benchmark: Sequence[Level]) -> list[MonthResult]:
    """Time-weighted return of each calendar month, oldest first."""
    if len(levels) < 2:
        return []
    ends: dict[tuple[int, int], Level] = {}
    for x in levels[1:]:
        ends[(x.date.year, x.date.month)] = x
    out: list[MonthResult] = []
    previous = levels[0]
    keys = sorted(ends)
    for i, (year, month) in enumerate(keys):
        last = ends[(year, month)]
        b0, b1 = level_at(benchmark, previous.date), level_at(benchmark, last.date)
        starts_late = i == 0 and previous.date > date(year, month, 1) - timedelta(days=1)
        # A month whose last weekday has passed is complete.
        month_end = date(year, month, monthrange(year, month)[1])
        while month_end.weekday() > 4:
            month_end -= timedelta(days=1)
        out.append(
            MonthResult(
                year,
                month,
                last.value / previous.value - 1,
                b1.value / b0.value - 1 if b0 and b1 else None,
                starts_late or (i == len(keys) - 1 and last.date < month_end),
            )
        )
        previous = last
    return out


def yearly(months: Sequence[MonthResult]) -> dict[int, tuple[float, float | None]]:
    """Each calendar year's linked return: portfolio and benchmark."""
    years: dict[int, list[MonthResult]] = defaultdict(list)
    for m in months:
        years[m.year].append(m)
    out: dict[int, tuple[float, float | None]] = {}
    for year, rows in years.items():
        mine, theirs = 1.0, 1.0
        for m in rows:
            mine *= 1 + m.portfolio
            theirs *= 1 + (m.benchmark or 0.0)
        whole = all(m.benchmark is not None for m in rows)
        out[year] = (mine - 1, theirs - 1 if whole else None)
    return out
