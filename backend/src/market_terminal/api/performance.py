"""PORT's Performance page: returns against a benchmark, and the saved benchmarks. Private
data, local store only."""

from __future__ import annotations

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from market_terminal.api.series import StoreDep
from market_terminal.portfolio.benchmark import Benchmark, Component, Rebalance, check
from market_terminal.portfolio.history import ACCOUNT
from market_terminal.portfolio.performance import Level, PeriodResult, yearly
from market_terminal.portfolio.report import performance_report
from market_terminal.store import SeriesStore

router = APIRouter(prefix="/portfolio", tags=["portfolio"])

MAX_COMPONENTS = 20


class ComponentModel(BaseModel):
    symbol: str = Field(min_length=1, max_length=40)
    #: Percent; a benchmark's weights add to 100.
    weight: float


class BenchmarkIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    rebalance: Rebalance
    components: list[ComponentModel] = Field(max_length=MAX_COMPONENTS)


class BenchmarkOut(BenchmarkIn):
    #: When this mix was saved. Results before it were already known then.
    saved_at: dt.datetime


class LevelOut(BaseModel):
    time: dt.date
    value: float


class ContributionOut(BaseModel):
    #: Null for fees, interest and other rows that belong to no holding.
    symbol: str | None
    #: Percentage points of the period's time-weighted return, not annualized. The rows add
    #: up to it.
    contribution: float
    #: Account currency. price + currency + income = gain.
    price: float
    currency: float
    income: float
    gain: float


class PeriodOut(BaseModel):
    period: Literal["1M", "3M", "YTD", "1Y", "3Y", "START"]
    #: Measured from this day's close.
    start: dt.date
    end: dt.date
    #: Longer than a year: every return below is per year.
    annualized: bool
    #: Percent, time-weighted: how the investments did.
    portfolio: float
    benchmark: float | None
    #: Percent, money-weighted: how the money did, including when it was deposited. The
    #: second is the same deposits put into the benchmark.
    money_weighted: float | None
    benchmark_money_weighted: float | None
    start_value: float
    net_deposits: float
    end_value: float
    benchmark_end_value: float | None
    #: Percent: the largest fall from an earlier peak within the period.
    drawdown: float
    benchmark_drawdown: float | None
    contributions: list[ContributionOut]


class MonthOut(BaseModel):
    month: int
    portfolio: float
    benchmark: float | None
    #: Not covered in full: the history starts or ends in this month.
    partial: bool


class YearOut(BaseModel):
    year: int
    portfolio: float
    benchmark: float | None
    months: list[MonthOut]


class Performance(BaseModel):
    currency: str
    benchmark: BenchmarkOut | None
    #: Why returns can't be calculated; everything below is then empty.
    blocked: list[str]
    #: Things that may affect the figures.
    notes: list[str]
    #: Distribution rows whose units agree with the rebuilt history, out of those compared.
    checks_passed: int
    checks: int
    end: dt.date | None
    #: Why the figures stop before the newest price, if they do.
    end_reason: str | None
    periods: list[PeriodOut]
    #: Growth of 100, time-weighted.
    portfolio_growth: list[LevelOut]
    benchmark_growth: list[LevelOut]
    #: Newest first.
    years: list[YearOut]
    #: Tickers the figures need. Ask /api/quotes for them to keep them stored and fresh.
    symbols: list[str]
    #: Those that price holdings, past and present; the others are for the benchmark and rates.
    holding_symbols: list[str]


def _pct(value: float | None) -> float | None:
    return None if value is None else value * 100


def _levels(levels: list[Level]) -> list[LevelOut]:
    return [LevelOut(time=x.date, value=x.value) for x in levels]


def _period(r: PeriodResult) -> PeriodOut:
    return PeriodOut(
        period=r.period,  # type: ignore[arg-type]
        start=r.start,
        end=r.end,
        annualized=r.annualized,
        portfolio=r.portfolio * 100,
        benchmark=_pct(r.benchmark),
        money_weighted=_pct(r.money_weighted),
        benchmark_money_weighted=_pct(r.benchmark_money_weighted),
        start_value=r.start_value,
        net_deposits=r.net_deposits,
        end_value=r.end_value,
        benchmark_end_value=r.benchmark_end_value,
        drawdown=r.drawdown * 100,
        benchmark_drawdown=_pct(r.benchmark_drawdown),
        contributions=[
            ContributionOut(
                symbol=None if c.symbol == ACCOUNT else c.symbol,
                contribution=c.contribution * 100,
                price=c.gain.price,
                currency=c.gain.currency,
                income=c.gain.income,
                gain=c.gain.total,
            )
            for c in r.contributions
        ],
    )


def _benchmark(b: Benchmark) -> BenchmarkOut:
    return BenchmarkOut(
        name=b.name,
        rebalance=b.rebalance,
        components=[ComponentModel(symbol=c.symbol, weight=c.weight) for c in b.components],
        saved_at=b.saved_at,
    )


def named_benchmark(store: SeriesStore, name: str) -> Benchmark | None:
    return next((b for b in store.benchmarks() if b.name.lower() == name.lower()), None)


@router.get("/performance", responses={404: {"description": "No such account"}})
def get_performance(
    store: StoreDep,
    account: Annotated[str | None, Query(max_length=20)] = None,
    benchmark: Annotated[str | None, Query(max_length=60)] = None,
) -> Performance:
    """Returns for one account (the first if none is given) against a saved benchmark."""
    accounts = {a.account: a for a in store.accounts()}
    chosen = accounts.get(account) if account else next(iter(accounts.values()), None)
    if chosen is None:
        raise HTTPException(404, f"No account {account}" if account else "No account yet")
    saved = named_benchmark(store, benchmark or "")
    r = performance_report(store, chosen.account, chosen.currency, saved)
    totals = yearly(r.months)
    return Performance(
        currency=r.currency,
        benchmark=_benchmark(saved) if saved else None,
        blocked=r.blocked,
        notes=r.notes,
        checks_passed=r.checks_passed,
        checks=r.checks,
        end=r.end,
        end_reason=r.end_reason,
        periods=[_period(p) for p in r.periods],
        portfolio_growth=_levels(r.levels),
        benchmark_growth=_levels(r.benchmark_levels),
        years=[
            YearOut(
                year=year,
                portfolio=mine * 100,
                benchmark=_pct(theirs),
                months=[
                    MonthOut(
                        month=m.month,
                        portfolio=m.portfolio * 100,
                        benchmark=_pct(m.benchmark),
                        partial=m.partial,
                    )
                    for m in r.months
                    if m.year == year
                ],
            )
            for year, (mine, theirs) in sorted(totals.items(), reverse=True)
        ],
        symbols=r.symbols,
        holding_symbols=r.holding_symbols,
    )


@router.get("/benchmarks")
def list_benchmarks(store: StoreDep) -> list[BenchmarkOut]:
    return [_benchmark(b) for b in store.benchmarks()]


@router.put("/benchmarks", responses={422: {"description": "The mix can't be used"}})
def save_benchmark(body: BenchmarkIn, store: StoreDep) -> BenchmarkOut:
    """Create a benchmark, or save a new version of it. Earlier versions are kept."""
    name = body.name.strip()
    components = tuple(Component(c.symbol.strip().upper(), c.weight) for c in body.components)
    problem = "Give it a name" if not name else check(components)
    if problem:
        raise HTTPException(422, problem)
    store.save_benchmark(Benchmark(name, components, body.rebalance, dt.datetime.now(dt.UTC)))
    saved = named_benchmark(store, name)
    assert saved is not None
    return _benchmark(saved)


@router.delete("/benchmarks", status_code=204, responses={404: {"description": "No such one"}})
def delete_benchmark(name: Annotated[str, Query(max_length=60)], store: StoreDep) -> None:
    if not store.delete_benchmark(name):
        raise HTTPException(404, f"No benchmark {name}")
