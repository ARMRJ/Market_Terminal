"""Series endpoints. They read only from the store; refresh goes through IngestService."""

from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from market_terminal.domain.models import IngestRun, SeriesDef
from market_terminal.ingest import IngestService
from market_terminal.store import SeriesStore

router = APIRouter(prefix="/series", tags=["series"])


# -- response models (the API contract; the TS client is generated from these) ---------


class IngestStatus(BaseModel):
    status: str
    finished_at: datetime
    rows: int
    error: str | None


class SeriesInfo(BaseModel):
    id: str
    title: str
    unit: str
    frequency: str
    description: str
    #: Who supplied the stored values, e.g. ["Bank of Canada"]. Empty until first ingest.
    sources: list[str]
    first_date: date | None
    last_date: date | None
    #: When the data was last fetched successfully (UTC). None if never.
    as_of: datetime | None
    last_ingest: IngestStatus | None


class Point(BaseModel):
    time: date
    value: float


class SeriesData(BaseModel):
    series: SeriesInfo
    points: list[Point]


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


def _info(store: SeriesStore, s: SeriesDef) -> SeriesInfo:
    ok = store.last_run(s.series_id, status="ok")
    observations = store.observations(s.series_id)
    return SeriesInfo(
        id=s.series_id,
        title=s.title,
        unit=s.unit,
        frequency=s.frequency,
        description=s.description,
        sources=store.sources(s.series_id),
        first_date=observations[0].date if observations else None,
        last_date=observations[-1].date if observations else None,
        as_of=ok.finished_at if ok else None,
        last_ingest=_status(store.last_run(s.series_id)),
    )


def _resolve(store: SeriesStore, series_id: str) -> SeriesDef:
    series = store.resolve(series_id)
    if series is None:
        known = ", ".join(s.series_id for s in store.list_series())
        raise HTTPException(404, f"Unknown series {series_id}. Available: {known}")
    return series


# -- routes ----------------------------------------------------------------------------


@router.get("")
def list_series(store: StoreDep) -> list[SeriesInfo]:
    return [_info(store, s) for s in store.list_series()]


@router.get("/{series_id}")
def get_series(
    series_id: str,
    store: StoreDep,
    start: Annotated[date | None, Query()] = None,
    end: Annotated[date | None, Query()] = None,
) -> SeriesData:
    """Values for one series. `series_id` may be our id (FX:USDCAD) or its code (USDCAD)."""
    series = _resolve(store, series_id)
    points = [
        Point(time=o.date, value=o.value) for o in store.observations(series.series_id, start, end)
    ]
    return SeriesData(series=_info(store, series), points=points)


@router.post("/{series_id}/refresh")
def refresh_series(series_id: str, store: StoreDep, ingest: IngestDep) -> SeriesInfo:
    """Fetch from the provider now. Provider errors are reported in `last_ingest`."""
    series = _resolve(store, series_id)
    ingest.ingest(series.series_id)
    return _info(store, series)
