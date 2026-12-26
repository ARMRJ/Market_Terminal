"""Workspace persistence: the front end's tabs and panels, and W's named worksheets.

The workspace and each worksheet are JSON documents the front end owns and versions (it
migrates old versions itself); the API only checks their size and stores them locally."""

import json
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel, Field

from market_terminal.api.series import StoreDep
from market_terminal.store.workspace_store import WorksheetExistsError

router = APIRouter(tags=["workspace"])

DEFAULT_ID = "default"
#: Generous for tabs, settings and drawings; stops a runaway client filling the disk.
MAX_WORKSPACE_BYTES = 2_000_000
MAX_WORKSHEET_BYTES = 1_000_000
MAX_WORKSHEET_SYMBOLS = 500

SheetName = Annotated[str, Path(min_length=1, max_length=60)]
Symbol = Annotated[str, Field(min_length=1, max_length=40)]


class Workspace(BaseModel):
    version: int = Field(ge=1)
    data: dict[str, Any]


class SavedWorkspace(Workspace):
    updated_at: datetime


class WorksheetIn(BaseModel):
    version: int = Field(ge=1)
    data: dict[str, Any]
    #: The sheet's securities, as typed; used to tell where a series is used.
    symbols: list[Symbol] = Field(max_length=MAX_WORKSHEET_SYMBOLS)


class WorksheetOut(BaseModel):
    name: str
    #: Order of the sheet tabs, from 0.
    position: int
    #: 0 for a list carried over from MON (`data` is `{"symbols": [...]}`).
    version: int
    data: dict[str, Any]
    symbols: list[str]
    updated_at: datetime


class WorksheetRename(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=60)]


class WorksheetOrder(BaseModel):
    names: list[Annotated[str, Field(min_length=1, max_length=60)]] = Field(max_length=500)


def _clean_name(name: str) -> str:
    clean = name.strip()
    if not clean:
        raise HTTPException(422, "name is empty")
    return clean


@router.get("/workspace")
def get_workspace(store: StoreDep) -> SavedWorkspace | None:
    """The saved workspace, or null if nothing has been saved yet."""
    saved = store.load_workspace(DEFAULT_ID)
    if saved is None:
        return None
    return SavedWorkspace(
        version=saved.version, data=json.loads(saved.data), updated_at=saved.updated_at
    )


@router.put("/workspace", responses={413: {"description": "Workspace too large"}})
def put_workspace(body: Workspace, store: StoreDep) -> SavedWorkspace:
    data = json.dumps(body.data, separators=(",", ":"))
    if len(data.encode()) > MAX_WORKSPACE_BYTES:
        raise HTTPException(413, f"Workspace larger than {MAX_WORKSPACE_BYTES} bytes")
    now = datetime.now(UTC)
    store.save_workspace(DEFAULT_ID, body.version, data, now)
    return SavedWorkspace(version=body.version, data=body.data, updated_at=now)


@router.get("/worksheets")
def list_worksheets(store: StoreDep) -> list[WorksheetOut]:
    """Every worksheet, in tab order."""
    return [
        WorksheetOut(
            name=w.name,
            position=w.position,
            version=w.version,
            data=json.loads(w.data),
            symbols=w.symbols,
            updated_at=w.updated_at,
        )
        for w in store.worksheets()
    ]


@router.put("/worksheets/{name}", responses={413: {"description": "Worksheet too large"}})
def put_worksheet(name: SheetName, body: WorksheetIn, store: StoreDep) -> WorksheetOut:
    """Create or replace a worksheet. A new one goes after the others."""
    clean = _clean_name(name)
    data = json.dumps(body.data, separators=(",", ":"))
    if len(data.encode()) > MAX_WORKSHEET_BYTES:
        raise HTTPException(413, f"Worksheet larger than {MAX_WORKSHEET_BYTES} bytes")
    symbols = list(dict.fromkeys(s.strip().upper() for s in body.symbols if s.strip()))
    saved = store.save_worksheet(clean, body.version, data, symbols, datetime.now(UTC))
    return WorksheetOut(
        name=clean,
        position=saved.position,
        version=body.version,
        data=body.data,
        symbols=symbols,
        updated_at=saved.updated_at,
    )


@router.post(
    "/worksheets/{name}/rename",
    status_code=204,
    responses={404: {"description": "No such sheet"}, 409: {"description": "Name taken"}},
)
def rename_worksheet(name: SheetName, body: WorksheetRename, store: StoreDep) -> None:
    try:
        found = store.rename_worksheet(name, _clean_name(body.name))
    except WorksheetExistsError as exc:
        raise HTTPException(409, str(exc)) from exc
    if not found:
        raise HTTPException(404, f"No worksheet named {name}")


@router.put("/worksheet-order", status_code=204)
def order_worksheets(body: WorksheetOrder, store: StoreDep) -> None:
    """Set the tab order: these sheets first, in this order."""
    store.order_worksheets(body.names)


@router.delete(
    "/worksheets/{name}", status_code=204, responses={404: {"description": "No such sheet"}}
)
def delete_worksheet(name: SheetName, store: StoreDep) -> None:
    if not store.delete_worksheet(name):
        raise HTTPException(404, f"No worksheet named {name}")
