"""Risk measures from daily returns. Pure calculations; the method is in docs/adr/0011.

Every figure is built from two or three others that the page shows too, so it can be checked by
hand: ratios use the displayed return per year and volatility, tail figures are averages of
real days, and the holdings' shares of risk add up to the portfolio's.

Returns and rates are fractions. A loss is negative.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from itertools import pairwise
from math import fsum, sqrt, sumprod

from market_terminal.portfolio.performance import annualize

#: Trading days in a year, the usual convention.
YEAR = 252
#: Trading days in a month.
MONTH = 21
#: Trading days in the rolling volatility.
ROLLING = 63
#: Fewer calendar days than this say too little about a year: no ratios.
WHOLE_YEAR = 360
_TINY = 1e-12


@dataclass(frozen=True)
class Series:
    """Growth of 1 on each day, and the returns between them."""

    dates: Sequence[date]
    #: One more than there are returns.
    levels: Sequence[float]
    returns: Sequence[float]

    @property
    def years(self) -> float:
        return (self.dates[-1] - self.dates[0]).days / 365


def series_of(dates: Sequence[date], values: Sequence[float]) -> Series:
    returns = [b / a - 1 for a, b in pairwise(values)]
    return Series(dates, [v / values[0] for v in values], returns)


def combine(parts: Sequence[tuple[float, Series]]) -> Series:
    """The parts held at fixed weights (fractions that add to 1): each day's return is the
    weighted average of theirs."""
    dates = parts[0][1].dates
    returns = [
        fsum(w * r for (w, _), r in zip(parts, day, strict=True))
        for day in zip(*(s.returns for _, s in parts), strict=True)
    ]
    levels = [1.0]
    for r in returns:
        levels.append(levels[-1] * (1 + r))
    return Series(dates, levels, returns)


def _centred(values: Sequence[float]) -> list[float]:
    mean = fsum(values) / len(values)
    return [v - mean for v in values]


def covariance(a: Sequence[float], b: Sequence[float]) -> float:
    return sumprod(_centred(a), _centred(b)) / (len(a) - 1)


def _ratio(top: float | None, bottom: float | None) -> float | None:
    return None if top is None or bottom is None or abs(bottom) < _TINY else top / bottom


# -- one series on its own -----------------------------------------------------------------


@dataclass(frozen=True)
class Drawdown:
    #: The largest fall from an earlier peak; 0 if there was none.
    worst: float
    peak: date | None
    trough: date | None
    #: When it was back at that peak; None if it hasn't been.
    recovered: date | None
    #: Below the highest level so far, on the last day.
    now: float
    #: Longest time below an earlier peak, in calendar days.
    longest: int
    #: Root mean square of the distance below the peak: deep and long falls count most.
    ulcer: float


def drawdown(s: Series) -> Drawdown:
    peak, peak_day = s.levels[0], s.dates[0]
    worst, top, bottom = 0.0, None, None
    recovered: date | None = None
    longest, squares, fall = 0, 0.0, 0.0
    for day, level in zip(s.dates, s.levels, strict=True):
        # A return to the exact same price can come out a hair lower after compounding.
        if level >= peak * (1 - _TINY):
            if top == peak_day and bottom is not None and recovered is None:
                recovered = day
            longest = max(longest, (day - peak_day).days if fall < 0 else 0)
            peak, peak_day, fall = max(peak, level), day, 0.0
        else:
            fall = level / peak - 1
            longest = max(longest, (day - peak_day).days)
        if fall < worst:
            worst, top, bottom, recovered = fall, peak_day, day, None
        squares += fall * fall
    return Drawdown(worst, top, bottom, recovered, fall, longest, sqrt(squares / len(s.levels)))


@dataclass(frozen=True)
class Tail:
    """The worst share of days: `days` of them. The `limit` is the mildest of those, the
    `average` their mean (value at risk and expected shortfall, from real days)."""

    days: int
    limit: float
    average: float


def tail(returns: Sequence[float], share: float) -> Tail:
    days = max(1, int(len(returns) * share + 1e-9))
    worst = sorted(returns)[:days]
    return Tail(days, worst[-1], fsum(worst) / days)


@dataclass(frozen=True)
class Alone:
    """Measures that need nothing but the series itself (and the cash rate)."""

    total_return: float
    #: Compounded per year; None if there is less than a year.
    annual_return: float | None
    volatility: float
    #: Volatility of the days below cash only.
    downside: float
    tail95: Tail
    tail99: Tail
    worst_day: float
    worst_day_date: date
    #: The worst stretch of 21 trading days, from the first date's close to the last's.
    worst_month: float
    worst_month_start: date
    worst_month_end: date
    drawdown: Drawdown
    skew: float | None
    #: Excess: 0 for a normal distribution.
    kurtosis: float | None
    sharpe: float | None
    sortino: float | None
    calmar: float | None


def alone(s: Series, cash: float) -> Alone:
    """`cash`: what cash earned a year."""
    r = s.returns
    n = len(r)
    total = s.levels[-1] / s.levels[0] - 1
    length = (s.dates[-1] - s.dates[0]).days
    annual = annualize(total, length) if length >= WHOLE_YEAR else None
    middle = _centred(r)
    spread = sqrt(sumprod(middle, middle) / n)
    volatility = sqrt(sumprod(middle, middle) / (n - 1) * YEAR)
    short = [min(x - cash / YEAR, 0.0) for x in r]
    downside = sqrt(sumprod(short, short) / n * YEAR)
    flat = spread < _TINY
    worst = min(range(n), key=lambda i: r[i])
    span = min(MONTH, n)
    month, at = min((s.levels[i + span] / s.levels[i] - 1, i) for i in range(n - span + 1))
    fall = drawdown(s)
    excess = None if annual is None else annual - cash
    return Alone(
        total_return=total,
        annual_return=annual,
        volatility=volatility,
        downside=downside,
        tail95=tail(r, 0.05),
        tail99=tail(r, 0.01),
        worst_day=r[worst],
        worst_day_date=s.dates[worst + 1],
        worst_month=month,
        worst_month_start=s.dates[at],
        worst_month_end=s.dates[at + span],
        drawdown=fall,
        skew=None if flat else fsum(x**3 for x in middle) / n / spread**3,
        kurtosis=None if flat else fsum(x**4 for x in middle) / n / spread**4 - 3,
        sharpe=_ratio(excess, volatility),
        sortino=_ratio(excess, downside),
        calmar=_ratio(annual, -fall.worst),
    )


# -- against the benchmark -----------------------------------------------------------------


@dataclass(frozen=True)
class Against:
    beta: float | None
    correlation: float | None
    #: Return per year beyond what beta explains (Jensen).
    alpha: float | None
    #: Volatility of the daily difference with the benchmark.
    tracking_error: float
    information: float | None
    treynor: float | None
    #: Share of the benchmark's moves made on the days it rose, and on those it fell.
    up_capture: float | None
    down_capture: float | None


def against(s: Series, benchmark: Series, own: Alone, theirs: Alone, cash: float) -> Against:
    cov = covariance(s.returns, benchmark.returns)
    beta = _ratio(cov, covariance(benchmark.returns, benchmark.returns))
    gap = [a - b for a, b in zip(s.returns, benchmark.returns, strict=True)]
    tracking = sqrt(covariance(gap, gap) * YEAR)
    ahead = alpha = treynor = None
    if own.annual_return is not None and theirs.annual_return is not None:
        ahead = own.annual_return - theirs.annual_return
        if beta is not None:
            alpha = own.annual_return - (cash + beta * (theirs.annual_return - cash))
            treynor = _ratio(own.annual_return - cash, beta)
    pairs = list(zip(s.returns, benchmark.returns, strict=True))
    up = [(a, b) for a, b in pairs if b > 0]
    down = [(a, b) for a, b in pairs if b < 0]
    return Against(
        beta=beta,
        correlation=_ratio(cov * YEAR, own.volatility * theirs.volatility),
        alpha=alpha,
        tracking_error=tracking,
        information=_ratio(ahead, tracking),
        treynor=treynor,
        up_capture=_ratio(fsum(a for a, _ in up), fsum(b for _, b in up)),
        down_capture=_ratio(fsum(a for a, _ in down), fsum(b for _, b in down)),
    )


# -- a holding within the portfolio --------------------------------------------------------


@dataclass(frozen=True)
class Within:
    #: How much the holding moves for each 1% move of the portfolio.
    beta: float | None
    correlation: float | None
    #: Share of the portfolio's variance. The holdings' shares add up to 1.
    risk_share: float | None
    #: Its points of the portfolio's volatility. They add up to it.
    risk_points: float | None
    #: Its share of the loss on the portfolio's worst 5% of days. They add up to 1.
    tail_share: float | None
    #: The portfolio's volatility if this were sold and the rest scaled up.
    volatility_without: float | None


def within(weight: float, s: Series, own: Alone, portfolio: Series, whole: Alone) -> Within:
    cov = covariance(s.returns, portfolio.returns)
    var = covariance(portfolio.returns, portfolio.returns)
    beta = _ratio(cov, var)
    share = None if beta is None else weight * beta
    order = sorted(range(len(portfolio.returns)), key=lambda i: portfolio.returns[i])
    worst = order[: whole.tail95.days]
    lost = fsum(portfolio.returns[i] for i in worst)
    rest = None
    if weight < 1 - 1e-9:
        others = [
            (p - weight * r) / (1 - weight)
            for p, r in zip(portfolio.returns, s.returns, strict=True)
        ]
        rest = sqrt(covariance(others, others) * YEAR)
    return Within(
        beta=beta,
        correlation=_ratio(cov * YEAR, own.volatility * whole.volatility),
        risk_share=share,
        risk_points=None if share is None else share * whole.volatility,
        tail_share=_ratio(weight * fsum(s.returns[i] for i in worst), lost),
        volatility_without=rest,
    )


def correlations(all_series: Sequence[Series]) -> list[list[float | None]]:
    centred = [_centred(s.returns) for s in all_series]
    size = [sqrt(sumprod(c, c)) for c in centred]
    out: list[list[float | None]] = [[None] * len(centred) for _ in centred]
    for i, a in enumerate(centred):
        for j in range(i + 1):
            out[i][j] = out[j][i] = _ratio(sumprod(a, centred[j]), size[i] * size[j])
    return out


def rolling_volatility(s: Series) -> list[tuple[date, float]]:
    """Volatility per year of the last 63 trading days, on each day that has them."""
    out: list[tuple[date, float]] = []
    for end in range(ROLLING, len(s.returns) + 1):
        middle = _centred(s.returns[end - ROLLING : end])
        out.append((s.dates[end], sqrt(sumprod(middle, middle) / (ROLLING - 1) * YEAR)))
    return out
