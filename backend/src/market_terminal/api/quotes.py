"""Quotes for W: the latest stored value of each series and its change from the previous
one. Read from the store only; asking for quotes starts a background update of
any that are due, and marks them as watched so the scheduler keeps them fresh."""

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from market_terminal.api.series import IngestDep, StoreDep
from market_terminal.domain.models import SeriesDef
from market_terminal.store import AmbiguousSymbolError, SeriesStore

router = APIRouter(prefix="/quotes", tags=["quotes"])

MAX_IDS = 200


class Quote(BaseModel):
    #: What was asked for, as typed (e.g. "AAPL").
    symbol: str
    #: Our series id, or None if the symbol isn't registered yet (add it with POST /series).
    id: str | None
    title: str
    kind: Literal["values", "bars"] | None
    unit: str
    currency: str
    #: Latest value: the close for bar series (today's partial bar while markets are open).
    last: float | None
    #: Change from the previous value.
    change: float | None
    #: Percent change from the previous value. None for series quoted in percent (rates),
    #: where the change itself is the meaningful number.
    change_pct: float | None
    volume: float | None
    #: The latest bar's open, high and low (bar series only).
    open: float | None = None
    high: float | None = None
    low: float | None = None
    #: Highest and lowest value over the year to `date` (bar highs/lows where available).
    high_52w: float | None = None
    low_52w: float | None = None
    #: Percent change over one month, since the end of last year, and over one year. None
    #: for series quoted in percent, as with `change_pct`.
    change_1m_pct: float | None = None
    change_ytd_pct: float | None = None
    change_1y_pct: float | None = None
    #: Date of `last`, and of the value it is compared with.
    date: dt.date | None
    prev_date: dt.date | None
    #: When the data was last fetched successfully (UTC).
    as_of: dt.datetime | None
    sources: list[str]
    #: Why the quote is missing or may be stale: unknown symbol, or the last fetch failed.
    error: str | None


def _is_percent(series: SeriesDef) -> bool:
    return series.unit.strip().lower() in {"percent", "%"}


def quote_for(
    store: SeriesStore, symbol: str, series: SeriesDef | None, error: str | None = None
) -> Quote:
    if series is None:
        return Quote(
            symbol=symbol,
            id=None,
            title="",
            kind=None,
            unit="",
            currency="",
            last=None,
            change=None,
            change_pct=None,
            volume=None,
            date=None,
            prev_date=None,
            as_of=None,
            sources=[],
            error=error or f"Unknown symbol {symbol}",
        )
    rows = store.latest(series.series_id, 2)
    last = rows[0] if rows else None
    prev = rows[1] if len(rows) > 1 else None
    change = last[1] - prev[1] if last and prev else None
    change_pct = (
        change / prev[1] * 100
        if change is not None and prev and prev[1] != 0 and not _is_percent(series)
        else None
    )
    stats = store.period_stats(series.series_id)
    percent = _is_percent(series)

    def since(base: float | None) -> float | None:
        if percent or last is None or base is None or base == 0:
            return None
        return (last[1] - base) / base * 100

    ok = store.last_run(series.series_id, status="ok")
    run = store.last_run(series.series_id)
    return Quote(
        symbol=symbol,
        id=series.series_id,
        title=series.title,
        kind=series.kind,
        unit=series.unit,
        currency=series.currency,
        last=last[1] if last else None,
        change=change,
        change_pct=change_pct,
        volume=last[2] if last else None,
        open=stats.open,
        high=stats.high,
        low=stats.low,
        high_52w=stats.high_52w,
        low_52w=stats.low_52w,
        change_1m_pct=since(stats.month_ago),
        change_ytd_pct=since(stats.year_end),
        change_1y_pct=since(stats.year_ago),
        date=last[0] if last else None,
        prev_date=prev[0] if prev else None,
        as_of=ok.finished_at if ok else None,
        sources=store.sources(series.series_id),
        error=run.error if run and run.status == "error" else None,
    )


@router.get("")
def get_quotes(
    store: StoreDep,
    ingest: IngestDep,
    ids: Annotated[list[str], Query(max_length=MAX_IDS)],
) -> list[Quote]:
    """One quote per requested id, in order. `ids` may be our ids (EQ:AAPL) or codes (AAPL).
    Unknown symbols come back with `id: null`; this never waits for a provider."""
    quotes: list[Quote] = []
    for symbol in ids:
        try:
            series, error = store.resolve(symbol), None
        except AmbiguousSymbolError as exc:
            series, error = None, str(exc)
        if series is not None:
            ingest.watch([series.series_id])
            ingest.update_if_due(series.series_id)
        quotes.append(quote_for(store, symbol, series, error))
    return quotes
