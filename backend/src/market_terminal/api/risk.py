"""PORT's Risk page: risk measures for each holding and for the portfolio. Private data, local
store only."""

from __future__ import annotations

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from market_terminal.api.performance import LevelOut, named_benchmark
from market_terminal.api.series import StoreDep
from market_terminal.portfolio import risk
from market_terminal.portfolio.risk_report import RiskReport, risk_report

router = APIRouter(prefix="/portfolio", tags=["portfolio"])

Window = Literal["1Y", "3Y", "5Y", "MAX"]


class Measures(BaseModel):
    """Percent, except ratios (sharpe, sortino, calmar), skew, kurtosis, days and dates.
    Losses are negative."""

    total_return: float
    #: Per year. Null, like the ratios, with less than a year of prices.
    annual_return: float | None
    volatility: float
    downside: float
    #: The worst 5% (or 1%) of days: how many they are, the mildest of them (value at risk)
    #: and their average (expected shortfall).
    var95: float
    shortfall95: float
    days95: int
    var99: float
    shortfall99: float
    days99: int
    worst_day: float
    worst_day_date: dt.date
    #: The worst 21 trading days in a row, between two closes.
    worst_month: float
    worst_month_start: dt.date
    worst_month_end: dt.date
    drawdown: float
    drawdown_peak: dt.date | None
    drawdown_trough: dt.date | None
    drawdown_recovered: dt.date | None
    drawdown_now: float
    #: Longest time below an earlier peak, in calendar days.
    drawdown_longest: int
    ulcer: float
    skew: float | None
    kurtosis: float | None
    sharpe: float | None
    sortino: float | None
    calmar: float | None


class Against(BaseModel):
    """Against the benchmark. Percent, except beta, correlation and information."""

    beta: float | None
    correlation: float | None
    alpha: float | None
    tracking_error: float
    information: float | None
    treynor: float | None
    up_capture: float | None
    down_capture: float | None


class Within(BaseModel):
    """Within the portfolio. Percent, except beta and correlation."""

    beta: float | None
    correlation: float | None
    #: Of the portfolio's variance; the holdings add up to 100.
    risk_share: float | None
    #: Points of the portfolio's volatility; the holdings add up to it.
    risk_points: float | None
    #: Of the loss on the portfolio's worst 5% of days; the holdings add up to 100.
    tail_share: float | None
    #: The portfolio's volatility without this holding.
    volatility_without: float | None


class RiskPosition(BaseModel):
    symbol: str
    name: str
    ticker: str
    #: Asset class of the ticker: EQ, ETF, FUND, CRYPTO...
    kind: str
    #: Empty if not known, as for funds.
    sector: str
    currency: str
    value: float
    #: Percent of the measured holdings.
    weight: float
    #: First day with a price in the account currency, and the exchange rate that starts then
    #: (e.g. USD/CAD), if it isn't the price that does.
    first: dt.date
    first_rate: str | None
    measures: Measures
    within: Within
    against: Against | None


class LimitOut(BaseModel):
    """Why the window starts later than asked for."""

    #: The holdings that can't be measured any earlier.
    symbols: list[str]
    #: The exchange rate that starts too late (e.g. USD/CAD). Null: their prices do.
    rate: str | None
    #: Whether there would be anything left without them.
    others: bool


class LeftOutOut(BaseModel):
    symbol: str
    ticker: str
    value: float | None
    reason: str
    by_user: bool


class FallOut(BaseModel):
    """What today's holdings did while the S&P 500 fell from its peak to its low. Percent."""

    name: str
    start: dt.date
    end: dt.date
    #: Of the holdings with prices then, at today's weights scaled up to a whole.
    portfolio: float | None
    #: Their share of the portfolio.
    covered: float
    benchmark: float | None
    #: By symbol. Null: no price (or exchange rate) yet.
    positions: dict[str, float | None]


class Risk(BaseModel):
    currency: str
    left_out: list[LeftOutOut]
    #: Things that may affect the figures.
    notes: list[str]
    #: Null when nothing can be measured; everything below is then empty.
    start: dt.date | None
    end: dt.date | None
    days: int
    limit: LimitOut | None
    #: Market value of the measured holdings, without cash.
    value: float
    #: Percent: the average cash rate over these days.
    cash_rate: float
    cash_source: str | None
    portfolio: Measures | None
    portfolio_against: Against | None
    benchmark_name: str | None
    benchmark: Measures | None
    benchmark_problem: str | None
    positions: list[RiskPosition]
    average_volatility: float | None
    average_correlation: float | None
    effective_holdings: float | None
    #: In the order of `positions`.
    correlations: list[list[float | None]]
    growth: list[LevelOut]
    benchmark_growth: list[LevelOut]
    #: Percent per year, over the last 63 trading days.
    volatility: list[LevelOut]
    benchmark_volatility: list[LevelOut]
    falls: list[FallOut]
    #: Tickers the figures need. Ask /api/quotes for them to keep them stored and fresh.
    symbols: list[str]


def _pct(value: float | None) -> float | None:
    return None if value is None else value * 100


def _measures(a: risk.Alone) -> Measures:
    d = a.drawdown
    return Measures(
        total_return=a.total_return * 100,
        annual_return=_pct(a.annual_return),
        volatility=a.volatility * 100,
        downside=a.downside * 100,
        var95=a.tail95.limit * 100,
        shortfall95=a.tail95.average * 100,
        days95=a.tail95.days,
        var99=a.tail99.limit * 100,
        shortfall99=a.tail99.average * 100,
        days99=a.tail99.days,
        worst_day=a.worst_day * 100,
        worst_day_date=a.worst_day_date,
        worst_month=a.worst_month * 100,
        worst_month_start=a.worst_month_start,
        worst_month_end=a.worst_month_end,
        drawdown=d.worst * 100,
        drawdown_peak=d.peak,
        drawdown_trough=d.trough,
        drawdown_recovered=d.recovered,
        drawdown_now=d.now * 100,
        drawdown_longest=d.longest,
        ulcer=d.ulcer * 100,
        skew=a.skew,
        kurtosis=a.kurtosis,
        sharpe=a.sharpe,
        sortino=a.sortino,
        calmar=a.calmar,
    )


def _against(a: risk.Against | None) -> Against | None:
    if a is None:
        return None
    return Against(
        beta=a.beta,
        correlation=a.correlation,
        alpha=_pct(a.alpha),
        tracking_error=a.tracking_error * 100,
        information=a.information,
        treynor=_pct(a.treynor),
        up_capture=_pct(a.up_capture),
        down_capture=_pct(a.down_capture),
    )


def _within(w: risk.Within) -> Within:
    return Within(
        beta=w.beta,
        correlation=w.correlation,
        risk_share=_pct(w.risk_share),
        risk_points=_pct(w.risk_points),
        tail_share=_pct(w.tail_share),
        volatility_without=_pct(w.volatility_without),
    )


def _growth(s: risk.Series | None) -> list[LevelOut]:
    if s is None:
        return []
    return [LevelOut(time=d, value=v * 100) for d, v in zip(s.dates, s.levels, strict=True)]


def _percents(points: list[tuple[dt.date, float]]) -> list[LevelOut]:
    return [LevelOut(time=d, value=v * 100) for d, v in points]


def _out(r: RiskReport, benchmark_name: str | None) -> Risk:
    return Risk(
        currency=r.currency,
        left_out=[
            LeftOutOut(
                symbol=x.symbol, ticker=x.ticker, value=x.value, reason=x.reason, by_user=x.by_user
            )
            for x in r.left_out
        ],
        notes=r.notes,
        start=r.start,
        end=r.end,
        days=r.days,
        limit=(
            LimitOut(symbols=r.limit.symbols, rate=r.limit.rate, others=r.limit.others)
            if r.limit
            else None
        ),
        value=r.value,
        cash_rate=r.cash * 100,
        cash_source=r.cash_source,
        portfolio=_measures(r.portfolio) if r.portfolio else None,
        portfolio_against=_against(r.portfolio_against),
        benchmark_name=benchmark_name,
        benchmark=_measures(r.benchmark) if r.benchmark else None,
        benchmark_problem=r.benchmark_problem,
        positions=[
            RiskPosition(
                symbol=p.symbol,
                name=p.name,
                ticker=p.ticker,
                kind=p.kind,
                sector=p.sector,
                currency=p.currency,
                value=p.value,
                weight=p.weight * 100,
                first=p.first,
                first_rate=p.first_rate,
                measures=_measures(p.alone),
                within=_within(p.within),
                against=_against(p.against),
            )
            for p in r.positions
        ],
        average_volatility=_pct(r.average_volatility),
        average_correlation=r.average_correlation,
        effective_holdings=r.effective_holdings,
        correlations=r.correlations,
        growth=_growth(r.growth),
        benchmark_growth=_growth(r.benchmark_growth),
        volatility=_percents(r.volatility),
        benchmark_volatility=_percents(r.benchmark_volatility),
        falls=[
            FallOut(
                name=f.name,
                start=f.start,
                end=f.end,
                portfolio=_pct(f.portfolio),
                covered=f.covered * 100,
                benchmark=_pct(f.benchmark),
                positions={s: _pct(v) for s, v in f.positions.items()},
            )
            for f in r.falls
        ],
        symbols=r.symbols,
    )


@router.get("/risk", responses={404: {"description": "No such account"}})
def get_risk(
    store: StoreDep,
    account: Annotated[str | None, Query(max_length=20)] = None,
    benchmark: Annotated[str | None, Query(max_length=60)] = None,
    window: Window = "3Y",
    without: Annotated[list[str] | None, Query(max_length=200)] = None,
) -> Risk:
    """Today's holdings, at today's weights, over past prices. `without`: symbols to leave
    out, e.g. because their short history cuts the window for all."""
    accounts = {a.account: a for a in store.accounts()}
    chosen = accounts.get(account) if account else next(iter(accounts.values()), None)
    if chosen is None:
        raise HTTPException(404, f"No account {account}" if account else "No account yet")
    saved = named_benchmark(store, benchmark or "")
    report = risk_report(
        store, chosen.account, chosen.currency, saved, window, frozenset(without or ())
    )
    return _out(report, saved.name if saved else None)
