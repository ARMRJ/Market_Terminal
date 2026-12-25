"""Download stored series as an Excel workbook."""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response

from market_terminal.api.series import StoreDep
from market_terminal.services.excel import export_series

router = APIRouter(prefix="/export", tags=["export"])

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_SERIES = 100


@router.get(
    "/series.xlsx",
    response_class=Response,
    responses={
        200: {"content": {XLSX: {"schema": {"type": "string", "format": "binary"}}}},
        404: {"description": "Unknown series"},
    },
)
def export_workbook(
    store: StoreDep,
    ids: Annotated[list[str], Query(min_length=1, max_length=MAX_SERIES)],
    start: date | None = None,
    end: date | None = None,
) -> Response:
    """Stored data of the series with these full ids: a list of the series, all of them side
    by side by date, and a sheet for each. Exports what is stored, without fetching."""
    if start and end and start > end:
        raise HTTPException(422, "The start date is after the end date")
    known = {s.series_id: s for s in store.list_series()}
    wanted = list(dict.fromkeys(ids))
    missing = [i for i in wanted if i not in known]
    if missing:
        raise HTTPException(404, f"Unknown series {', '.join(missing)}")
    content = export_series(store, [known[i] for i in wanted], start, end)
    return Response(
        content,
        media_type=XLSX,
        headers={"Content-Disposition": 'attachment; filename="market-data.xlsx"'},
    )
