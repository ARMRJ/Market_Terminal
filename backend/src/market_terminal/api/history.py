"""Prices of many series over a period, in one call, for W's small charts. Read from the
store only. It starts no updates: `/quotes`, asked for the same series, does that."""

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from market_terminal.api.series import StoreDep
from market_terminal.store import AmbiguousSymbolError, SeriesStore

router = APIRouter(prefix="/history", tags=["history"])

MAX_IDS = 200

Period = Literal["1M", "3M", "6M", "YTD", "1Y", "5Y"]


class History(BaseModel):
    #: What was asked for, as typed (e.g. "AAPL").
    symbol: str
    #: Date of the last value. None if there is no data, or the symbol isn't known.
    end: dt.date | None
    #: The last value on or before the start of the period. None if the series is younger.
    base: float | None
    #: Oldest first: one value per date, or one per week for 5Y. The (split-adjusted) close
    #: for bar series.
    closes: list[float]
    #: As long as `closes`. Null unless `bars` was asked for and the series has bars.
    opens: list[float] | None
    highs: list[float] | None
    lows: list[float] | None
    volumes: list[float | None] | None


def _resolve(store: SeriesStore, symbol: str) -> str | None:
    try:
        series = store.resolve(symbol)
    except AmbiguousSymbolError:
        return None
    return series.series_id if series else None


@router.get("")
def get_history(
    store: StoreDep,
    ids: Annotated[list[str], Query(max_length=MAX_IDS)],
    period: Period = "3M",
    bars: bool = False,
) -> list[History]:
    """One entry per requested id, in order. The period ends at each series' own last date.
    `bars` adds open, high, low and volume."""
    known = {symbol: _resolve(store, symbol) for symbol in ids}
    found = store.period_history([id_ for id_ in known.values() if id_], period)
    out: list[History] = []
    for symbol in ids:
        history = found.get(known[symbol] or "")
        rows = history.bars if history else []
        full = [
            (r.open, r.high, r.low)
            for r in rows
            if bars and r.open is not None and r.high is not None and r.low is not None
        ]
        has_bars = bool(rows) and len(full) == len(rows)
        out.append(
            History(
                symbol=symbol,
                end=rows[-1].date if rows else None,
                base=history.base if history else None,
                closes=[r.close for r in rows],
                opens=[o for o, _, _ in full] if has_bars else None,
                highs=[h for _, h, _ in full] if has_bars else None,
                lows=[low for _, _, low in full] if has_bars else None,
                volumes=[r.volume for r in rows] if has_bars else None,
            )
        )
    return out
