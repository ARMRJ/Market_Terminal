"""Series endpoints. Reads come only from the store; adding and refreshing go through
IngestService, which is the only code that talks to providers."""

import logging
from datetime import date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from market_terminal.catalog import CATALOG
from market_terminal.domain.models import IngestRun, SeriesDef
from market_terminal.domain.ports import UnsupportedSymbolError
from market_terminal.ingest import IngestService
from market_terminal.store import (
    AmbiguousSymbolError,
    DuplicateSeriesError,
    SeriesStatus,
    SeriesStore,
)

BUILT_IN = {s.series_id for s in CATALOG}

router = APIRouter(prefix="/series", tags=["series"])
log = logging.getLogger(__name__)


# -- request/response models (the API contract; the TS client is generated from these) -


class IngestStatus(BaseModel):
    status: str
    finished_at: datetime
    rows: int
    error: str | None


class SeriesInfo(BaseModel):
    id: str
    title: str
    #: "values": one number per date. "bars": daily OHLCV (stocks, ETFs, crypto, indices).
    kind: Literal["values", "bars"]
    unit: str
    currency: str
    frequency: str
    #: Who supplies the series, e.g. "Bank of Canada". Known before the first fetch.
    source_name: str
    #: Type of series, the id's prefix: EQ, ETF, FUND, CRYPTO, INDEX, FUT, FX, RATE, MACRO.
    asset_class: str
    #: Details only this type has: exchange, sector, industry, country, tenor, ...
    attributes: dict[str, str]
    description: str
    #: Who supplied the stored values, e.g. ["Bank of Canada"]. Empty until first ingest.
    sources: list[str]
    first_date: date | None
    last_date: date | None
    #: When the data was last fetched successfully (UTC). None if never.
    as_of: datetime | None
    last_ingest: IngestStatus | None
    #: An update is running: newer data may follow in a few seconds, so read again soon.
    updating: bool
    #: Part of the built-in catalog, so it can't be removed.
    built_in: bool


class SeriesUsage(BaseModel):
    """Where a series is used. Those screens would add it back after it is removed."""

    #: Names of the W sheets that list it.
    worksheets: list[str]
    #: Portfolio symbols priced by this series.
    positions: list[str]


class Point(BaseModel):
    time: date
    value: float


class BarOut(BaseModel):
    time: date
    open: float
    high: float
    low: float
    #: Split-adjusted close, as quoted. What candles and price lines show.
    close: float
    #: Split- and dividend-adjusted close. What comparisons (rebase, % change) use.
    adj_close: float
    volume: float | None


class SeriesData(BaseModel):
    series: SeriesInfo
    #: The plain line: values, or the (split-adjusted) close for bar series.
    points: list[Point]
    #: Daily bars for "bars" series, otherwise null.
    bars: list[BarOut] | None
    #: Payouts per share by ex-date, and splits as new shares per old share. Empty for types
    #: that have none.
    dividends: list[Point]
    capital_gains: list[Point]
    splits: list[Point]


class AddSeries(BaseModel):
    #: A ticker as the provider knows it, e.g. "AAPL", "RY.TO", "BTC-USD", "^GSPC".
    symbol: str


# -- dependencies ----------------------------------------------------------------------


def get_store(request: Request) -> SeriesStore:
    return request.app.state.store


def get_ingest(request: Request) -> IngestService:
    return request.app.state.ingest


StoreDep = Annotated[SeriesStore, Depends(get_store)]
IngestDep = Annotated[IngestService, Depends(get_ingest)]


def _status(run: IngestRun | None) -> IngestStatus | None:
    if run is None:
        return None
    return IngestStatus(
        status=run.status, finished_at=run.finished_at, rows=run.rows, error=run.error
    )


def _describe(s: SeriesDef, status: SeriesStatus, updating: bool = False) -> SeriesInfo:
    return SeriesInfo(
        id=s.series_id,
        title=s.title,
        kind=s.kind,
        unit=s.unit,
        currency=s.currency,
        frequency=s.frequency,
        source_name=s.source_name,
        asset_class=s.asset_class,
        attributes=s.attributes,
        description=s.description,
        sources=status.sources,
        first_date=status.first_date,
        last_date=status.last_date,
        as_of=status.last_ok,
        last_ingest=_status(status.last_run),
        updating=updating,
        built_in=s.series_id in BUILT_IN,
    )


def _info(store: SeriesStore, s: SeriesDef, updating: bool = False) -> SeriesInfo:
    status = store.overview(s.series_id).get(s.series_id, SeriesStatus())
    return _describe(s, status, updating)


def _resolve(store: SeriesStore, series_id: str) -> SeriesDef:
    try:
        series = store.resolve(series_id)
    except AmbiguousSymbolError as exc:
        raise HTTPException(409, str(exc)) from exc
    if series is None:
        raise HTTPException(404, f"Unknown series {series_id}")
    return series


# -- routes ----------------------------------------------------------------------------


@router.get("")
def list_series(store: StoreDep, ingest: IngestDep) -> list[SeriesInfo]:
    """Every series in the database."""
    overview = store.overview()
    return [
        _describe(s, overview.get(s.series_id, SeriesStatus()), ingest.is_updating(s.series_id))
        for s in store.list_series()
    ]


@router.get("/search")
def search_series(
    store: StoreDep,
    q: Annotated[str, Query(max_length=100)] = "",
    limit: int = Query(20, ge=1, le=50),
) -> list[SeriesInfo]:
    """Known series matching `q` (by code, id or title). Tickers not yet added are not
    listed here; typing one in G adds it."""
    return [_info(store, s) for s in store.search(q, limit)]


@router.post("", responses={404: {"description": "No provider knows the symbol"}})
def add_series(body: AddSeries, ingest: IngestDep, store: StoreDep) -> SeriesInfo:
    """Register a ticker on first use and fetch its history. Returns the existing series if
    it is already known. 404 if no provider knows it; 502 if the provider can't be reached."""
    symbol = body.symbol.strip()
    if not symbol:
        raise HTTPException(422, "symbol is empty")
    try:
        series = ingest.register(symbol)
    except UnsupportedSymbolError as exc:
        raise HTTPException(422, str(exc)) from exc
    except (AmbiguousSymbolError, DuplicateSeriesError) as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        log.warning("lookup of %s failed: %s", symbol, exc)
        raise HTTPException(502, f"Could not look up {symbol}: {exc}") from exc
    if series is None:
        raise HTTPException(404, f"Unknown symbol {symbol}: not in the catalog or on Yahoo Finance")
    return _info(store, series)


@router.get("/{series_id}", responses={404: {"description": "Unknown series"}})
def get_series(
    series_id: str,
    store: StoreDep,
    ingest: IngestDep,
    start: Annotated[date | None, Query()] = None,
    end: Annotated[date | None, Query()] = None,
) -> SeriesData:
    """Data for one series. `series_id` may be our id (EQ:AAPL) or its code (AAPL).
    Returns what is stored at once. If data may be missing, an update starts in the background
    and `series.updating` is true."""
    series = _resolve(store, series_id)
    updating = ingest.update_if_due(series.series_id)  # before reading, so we never miss data
    if series.kind == "bars":
        bars = [
            BarOut(
                time=b.date,
                open=b.open,
                high=b.high,
                low=b.low,
                close=b.close,
                adj_close=b.adj_close,
                volume=b.volume,
            )
            for b in store.bars(series.series_id, start, end)
        ]
        points = [Point(time=b.time, value=b.close) for b in bars]
        events: dict[str, list[Point]] = {"dividend": [], "capital_gain": [], "split": []}
        for a in store.actions(series.series_id):
            if (start is None or a.ex_date >= start) and (end is None or a.ex_date <= end):
                events[a.kind].append(Point(time=a.ex_date, value=a.value))
        return SeriesData(
            series=_info(store, series, updating),
            points=points,
            bars=bars,
            dividends=events["dividend"],
            capital_gains=events["capital_gain"],
            splits=events["split"],
        )

    points = [
        Point(time=o.date, value=o.value) for o in store.observations(series.series_id, start, end)
    ]
    return SeriesData(
        series=_info(store, series, updating),
        points=points,
        bars=None,
        dividends=[],
        capital_gains=[],
        splits=[],
    )


@router.post("/{series_id}/refresh", responses={404: {"description": "Unknown series"}})
def refresh_series(series_id: str, store: StoreDep, ingest: IngestDep) -> SeriesInfo:
    """Fetch from the provider now. Provider errors are reported in `last_ingest`."""
    series = _resolve(store, series_id)
    ingest.ingest(series.series_id)
    return _info(store, series)


@router.get("/{series_id}/usage", responses={404: {"description": "Unknown series"}})
def series_usage(series_id: str, store: StoreDep) -> SeriesUsage:
    """The worksheets and portfolio symbols that use a series."""
    series = _resolve(store, series_id)

    def uses(symbol: str) -> bool:
        try:
            return store.resolve(symbol) == series
        except AmbiguousSymbolError:
            return False

    return SeriesUsage(
        worksheets=[w.name for w in store.worksheets() if any(uses(s) for s in w.symbols)],
        positions=sorted(
            s.symbol for s in store.symbol_settings().values() if uses(s.quote_symbol)
        ),
    )


@router.delete(
    "/{series_id}",
    status_code=204,
    responses={
        404: {"description": "Unknown series"},
        409: {"description": "Built-in series can't be removed"},
    },
)
def remove_series(series_id: str, store: StoreDep, ingest: IngestDep) -> None:
    """Delete a series and all its data. Takes the full id only, so a short name can't
    delete the wrong one."""
    series = store.get_series(series_id)
    if series is None:
        raise HTTPException(404, f"Unknown series {series_id}")
    if series.series_id in BUILT_IN:
        raise HTTPException(409, f"{series.series_id} is built in and can't be removed")
    ingest.remove(series.series_id)
