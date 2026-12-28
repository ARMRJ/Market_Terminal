"""Everything PORT's Risk page shows for one account: today's holdings, at today's weights, over
past prices. Gathers stored data, decides which days and holdings can be measured, and runs the
calculations. Reads the local store only."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from itertools import combinations

from market_terminal.portfolio import risk
from market_terminal.portfolio.benchmark import Benchmark, Component, Prices, benchmark_levels
from market_terminal.portfolio.history import Carried
from market_terminal.portfolio.market import Market, Rates, market
from market_terminal.portfolio.performance import months_before
from market_terminal.portfolio.price_checks import MAX_GAP, price_problems
from market_terminal.portfolio.service import ValuedPosition, value_account
from market_terminal.store import SeriesStore

#: Months in each window. None: as far back as every holding has prices.
WINDOWS: dict[str, int | None] = {"1Y": 12, "3Y": 36, "5Y": 60, "MAX": None}
#: A holding needs this many daily returns to be measured.
MIN_DAYS = 60
#: What cash earned, by account currency. The first series with data is used.
CASH_RATES = {"CAD": ("RATE:CA.CORRA", "RATE:CA.POLICY")}

#: Falls of the S&P 500, from its highest close to its lowest.
FALLS = (
    ("Financial crisis", date(2007, 10, 9), date(2009, 3, 9)),
    ("Euro debt crisis", date(2011, 4, 29), date(2011, 10, 3)),
    ("Late 2018", date(2018, 9, 20), date(2018, 12, 24)),
    ("Covid", date(2020, 2, 19), date(2020, 3, 23)),
    ("Rate rises of 2022", date(2022, 1, 3), date(2022, 10, 12)),
    ("Tariffs of 2025", date(2025, 2, 19), date(2025, 4, 8)),
)


@dataclass(frozen=True)
class LeftOut:
    symbol: str
    ticker: str
    #: None if it has no price at all.
    value: float | None
    reason: str
    #: The user left it out, so they can put it back.
    by_user: bool


@dataclass(frozen=True)
class Limit:
    """Why the window starts later than asked for."""

    #: The holdings that can't be measured any earlier.
    symbols: list[str]
    #: The exchange rate that starts too late, e.g. "USD/CAD". None: their prices do.
    rate: str | None
    #: Whether there would be anything left without them.
    others: bool


@dataclass(frozen=True)
class PositionRisk:
    symbol: str
    name: str
    ticker: str
    #: Asset class of the ticker (EQ, ETF, ...), its sector ("" if not known), and the
    #: currency it is priced in.
    kind: str
    sector: str
    currency: str
    value: float
    #: Share of the measured holdings.
    weight: float
    #: The first day with a price in the account currency, and the exchange rate that starts
    #: then, if it isn't the price that does.
    first: date
    first_rate: str | None
    alone: risk.Alone
    within: risk.Within
    against: risk.Against | None


@dataclass(frozen=True)
class Fall:
    """What today's holdings did while the market fell."""

    name: str
    start: date
    end: date
    #: The holdings that traded then, at today's weights scaled up to a whole.
    portfolio: float | None
    #: Share of the portfolio that they are.
    covered: float
    benchmark: float | None
    #: By symbol. None: not trading yet.
    positions: dict[str, float | None]


@dataclass
class RiskReport:
    currency: str
    left_out: list[LeftOut] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    #: Measured from the close of `start` to that of `end`.
    start: date | None = None
    end: date | None = None
    #: Daily returns measured.
    days: int = 0
    limit: Limit | None = None
    #: Market value of the measured holdings.
    value: float = 0.0
    #: Average cash rate over the days measured, and where it comes from.
    cash: float = 0.0
    cash_source: str | None = None
    portfolio: risk.Alone | None = None
    portfolio_against: risk.Against | None = None
    benchmark: risk.Alone | None = None
    #: Why there is no comparison, if a benchmark was asked for.
    benchmark_problem: str | None = None
    #: Largest first.
    positions: list[PositionRisk] = field(default_factory=list)
    #: The holdings' volatilities, averaged by weight: the risk without diversification.
    average_volatility: float | None = None
    average_correlation: float | None = None
    #: As many holdings of equal size would be equally concentrated.
    effective_holdings: float | None = None
    #: In the order of `positions`.
    correlations: list[list[float | None]] = field(default_factory=list)
    growth: risk.Series | None = None
    benchmark_growth: risk.Series | None = None
    volatility: list[tuple[date, float]] = field(default_factory=list)
    benchmark_volatility: list[tuple[date, float]] = field(default_factory=list)
    falls: list[Fall] = field(default_factory=list)
    #: Tickers these figures need, for the screen to register and keep up to date.
    symbols: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class _Held:
    position: ValuedPosition
    market: Market
    prices: Prices
    value: float

    @property
    def first(self) -> date:
        first = self.prices.first
        assert first is not None  # checked by _why_unusable
        return first


def _why_unusable(p: ValuedPosition, m: Market) -> str | None:
    if m.series is None:
        return (
            f"{p.quote_symbol} isn't in the database. If that isn't its ticker, change it under "
            "Positions (Cboe Canada listings end in .NE)"
        )
    if m.series.kind != "bars" or not m.total_return.closes:
        return f"no market prices for {p.quote_symbol}"
    if m.total_return.first is None:
        return f"no exchange rate for {m.series.currency}"
    if not p.market_value or p.market_value <= 0:
        return "no market value"
    return None


def _trading_days(held: Sequence[_Held]) -> list[date]:
    """Weekdays on which holdings worth at least half of the total traded. Others keep their
    last price, so a holiday in one country isn't lost or counted twice."""
    traded: dict[date, float] = defaultdict(float)
    for h in held:
        for o in h.prices.closes:
            if o.date.weekday() < 5:
                traded[o.date] += h.value
    half = sum(h.value for h in held) / 2
    return sorted(d for d, value in traded.items() if value >= half * (1 - 1e-9))


def _values(prices: Prices, days: Sequence[date]) -> list[float]:
    """In the account currency, on days from the first price on."""
    closes = Carried(prices.closes)
    fx = Carried(prices.fx) if prices.fx is not None else None
    out: list[float] = []
    for day in days:
        close, rate = closes.at(day), fx.at(day) if fx else 1.0
        assert close is not None and rate is not None
        out.append(close * rate)
    return out


def _pair(m: Market, currency: str) -> str | None:
    """The exchange rate that decides how far back a ticker goes, or None if its prices do."""
    late = m.series is not None and m.total_return.rate_starts_later
    return f"{m.series.currency}/{currency}" if m.series and late else None


def _choose(held: list[_Held], out: RiskReport) -> tuple[list[_Held], list[date]]:
    """What can be measured, and all the days it could be. Leaves out holdings whose prices
    stopped, then those that have only just begun, newest first. One at a time, because each
    changes which days count."""
    last = {h.position.symbol: _last_weekday(h.prices) for h in held}
    newest = max(last.values(), default=date.min)
    fresh: list[_Held] = []
    for h in held:
        day = last[h.position.symbol]
        if day < newest - MAX_GAP:
            out.left_out.append(_left_out(h.position, f"no prices since {day}"))
        else:
            fresh.append(h)
    while fresh:
        days = _trading_days(fresh)
        moves = {h.position.symbol: max(sum(d >= h.first for d in days) - 1, 0) for h in fresh}
        short = [h for h in fresh if moves[h.position.symbol] < MIN_DAYS]
        if not short:
            return fresh, days
        h = max(short, key=lambda x: x.first)
        rate = _pair(h.market, out.currency)
        why = f", because the {rate} rate starts on {h.first}" if rate else ""
        out.left_out.append(
            _left_out(
                h.position,
                f"only {moves[h.position.symbol]} daily moves to measure{why}; "
                f"{MIN_DAYS} are needed",
            )
        )
        fresh = [x for x in fresh if x is not h]
    return [], []


def _last_weekday(prices: Prices) -> date:
    return max((o.date for o in prices.closes if o.date.weekday() < 5), default=date.min)


def _left_out(p: ValuedPosition, reason: str, by_user: bool = False) -> LeftOut:
    return LeftOut(p.symbol, p.quote_symbol, p.market_value, reason, by_user)


def _cash_rate(
    store: SeriesStore, currency: str, start: date, end: date
) -> tuple[float, str] | None:
    for series_id in CASH_RATES.get(currency, ()):
        series = store.resolve(series_id)
        rows = store.observations(series_id, start, end) if series else []
        if series and rows:
            return sum(o.value for o in rows) / len(rows) / 100, series.title
    return None


def _change(prices: Prices, start: date, end: date) -> float | None:
    """Return between two closes; None unless it was trading at the start."""
    first = prices.first
    if first is None or first > start:
        return None
    a, b = _values(prices, [start, end])
    return b / a - 1


def _falls(
    held: Sequence[_Held],
    total: float,
    parts: Sequence[tuple[Component, Prices]],
    benchmark: Benchmark | None,
) -> list[Fall]:
    out: list[Fall] = []
    for name, start, end in FALLS:
        moves = {h.position.symbol: _change(h.prices, start, end) for h in held}
        known = [(h.value, m) for h in held if (m := moves[h.position.symbol]) is not None]
        weight = sum(v for v, _ in known)
        theirs = None
        if benchmark:
            days = [start + timedelta(days=n) for n in range((end - start).days + 1)]
            levels = benchmark_levels(parts, benchmark.rebalance, days)
            if levels and levels[0].date == start:
                theirs = levels[-1].value / levels[0].value - 1
        mine = sum(v * m for v, m in known) / weight if weight else None
        out.append(Fall(name, start, end, mine, weight / total, theirs, moves))
    return out


def _stale_rates(markets: Sequence[Market], end: date) -> list[str]:
    stopped: dict[str, date] = {}
    for m in markets:
        fx = m.quotes.fx
        if fx and fx[-1].date < end - MAX_GAP and m.series:
            stopped[m.series.currency] = fx[-1].date
    return [f"No {c} exchange rate since {d}" for c, d in sorted(stopped.items())]


def _no_comparison(
    benchmark: Benchmark, parts: Sequence[tuple[Component, Market]], begin: date, currency: str
) -> str | None:
    """Why the benchmark can't be measured from `begin` on, or None."""
    unpriced = [c.symbol for c, m in parts if not m.total_return.closes]
    if unpriced:
        return f"No prices stored yet for {', '.join(unpriced)}"
    unrated = sorted({m.series.currency for _, m in parts if m.series and not m.total_return.first})
    if unrated:
        return f"No exchange rate for {', '.join(unrated)}"
    since, latest = max(
        ((first, m) for _, m in parts if (first := m.total_return.first)), key=lambda x: x[0]
    )
    if since <= begin:
        return None
    rate = _pair(latest, currency)
    if rate:
        return f"{benchmark.name} needs the {rate} rate, which starts on {since}"
    return f"{benchmark.name} has prices only since {since}"


def risk_report(
    store: SeriesStore,
    account: str,
    currency: str,
    benchmark: Benchmark | None,
    window: str = "3Y",
    without: Collection[str] = (),
) -> RiskReport:
    """`without`: symbols the user leaves out, e.g. because their history is short."""
    out = RiskReport(currency)
    rates = Rates(store, currency)
    held: list[_Held] = []
    tickers: set[str] = set()
    for p in value_account(store, account).positions:
        m = market(store, p.quote_symbol, rates)
        rates.into(p.price_currency)  # the rate is needed before the ticker itself is known
        tickers.add(p.quote_symbol)
        reason = _why_unusable(p, m)
        if p.symbol in without:
            out.left_out.append(_left_out(p, "left out by you", by_user=True))
        elif reason:
            out.left_out.append(_left_out(p, reason))
        else:
            held.append(_Held(p, m, m.total_return, p.market_value or 0.0))
    components = benchmark.components if benchmark else ()
    parts = [(c, market(store, c.symbol, rates)) for c in components]
    priced = [(c, m.total_return) for c, m in parts]
    out.symbols = sorted({*tickers, *(c.symbol for c in components), *rates.needed})

    held.sort(key=lambda h: (-h.value, h.position.symbol))
    held, days = _choose(held, out)
    if not held:
        return out

    # The window: from the close on or before its first day, but not before every holding traded.
    end = days[-1]
    months = WINDOWS[window]
    youngest = max(held, key=lambda h: h.first)
    wanted = months_before(end, months) if months else date.min
    possible = [d for d in days if d >= youngest.first]
    begin = max((d for d in possible if d <= wanted), default=possible[0])
    if begin > wanted + MAX_GAP:
        late = [h.position.symbol for h in held if h.first == youngest.first]
        out.limit = Limit(late, _pair(youngest.market, currency), others=len(late) < len(held))
    days = [d for d in possible if d >= begin]
    out.start, out.end, out.days = begin, end, len(days) - 1
    out.value = sum(h.value for h in held)

    cash = _cash_rate(store, currency, begin, end)
    if cash:
        out.cash, out.cash_source = cash
    else:
        out.notes.append(
            "No cash rate is stored for these dates: ratios assume cash earned nothing"
        )

    weights = [h.value / out.value for h in held]
    each = [risk.series_of(days, _values(h.prices, days)) for h in held]
    whole = risk.combine(list(zip(weights, each, strict=True)))
    out.portfolio = risk.alone(whole, out.cash)
    out.growth, out.volatility = whole, risk.rolling_volatility(whole)

    compared: risk.Series | None = None
    if benchmark:
        out.benchmark_problem = _no_comparison(benchmark, parts, begin, currency)
        if out.benchmark_problem is None:
            levels = benchmark_levels(priced, benchmark.rebalance, days)
            compared = risk.series_of(days, [x.value for x in levels])
            out.benchmark = risk.alone(compared, out.cash)
            out.portfolio_against = risk.against(
                whole, compared, out.portfolio, out.benchmark, out.cash
            )
            out.benchmark_growth = compared
            out.benchmark_volatility = risk.rolling_volatility(compared)

    for h, weight, s in zip(held, weights, each, strict=True):
        series = h.market.series
        assert series is not None  # checked by _why_unusable
        own = risk.alone(s, out.cash)
        out.positions.append(
            PositionRisk(
                symbol=h.position.symbol,
                name=h.position.name,
                ticker=h.position.quote_symbol,
                kind=series.asset_class,
                sector=series.attributes.get("sector", ""),
                currency=series.currency or h.position.price_currency,
                value=h.value,
                weight=weight,
                first=h.first,
                first_rate=_pair(h.market, currency),
                alone=own,
                within=risk.within(weight, s, own, whole, out.portfolio),
                against=(
                    risk.against(s, compared, own, out.benchmark, out.cash)
                    if compared and out.benchmark
                    else None
                ),
            )
        )
        name = h.position.symbol
        out.notes += [f"{name}: {p}" for p in price_problems(h.market.bars, begin, end)]
    if compared:
        for c, m in parts:
            out.notes += [f"Benchmark {c.symbol}: {p}" for p in price_problems(m.bars, begin, end)]
    used = [h.market for h in held] + ([m for _, m in parts] if compared else [])
    out.notes += _stale_rates(used, end)

    out.average_volatility = sum(p.weight * p.alone.volatility for p in out.positions)
    out.effective_holdings = 1 / sum(w * w for w in weights)
    out.correlations = risk.correlations(each)
    pairs = [
        c for i, j in combinations(range(len(held)), 2) if (c := out.correlations[i][j]) is not None
    ]
    out.average_correlation = sum(pairs) / len(pairs) if pairs else None
    out.falls = _falls(held, out.value, priced, benchmark)
    return out
