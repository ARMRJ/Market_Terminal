"""Workspace persistence: the front end's tabs and panels, and named watchlists.

The workspace is one JSON document the front end owns and versions (it migrates old
versions itself); the API only checks its size and stores it locally."""

import json
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel, Field

from market_terminal.api.series import StoreDep

router = APIRouter(tags=["workspace"])

DEFAULT_ID = "default"
#: Generous for tabs, settings and drawings; stops a runaway client filling the disk.
MAX_WORKSPACE_BYTES = 2_000_000
MAX_WATCHLIST_SYMBOLS = 500

WatchlistName = Annotated[str, Path(min_length=1, max_length=60)]


class Workspace(BaseModel):
    version: int = Field(ge=1)
    data: dict[str, Any]


class SavedWorkspace(Workspace):
    updated_at: datetime


class WatchlistIn(BaseModel):
    symbols: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(
        max_length=MAX_WATCHLIST_SYMBOLS
    )


class WatchlistOut(BaseModel):
    name: str
    symbols: list[str]
    updated_at: datetime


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


@router.get("/watchlists")
def list_watchlists(store: StoreDep) -> list[WatchlistOut]:
    return [
        WatchlistOut(name=w.name, symbols=w.symbols, updated_at=w.updated_at)
        for w in store.watchlists()
    ]


@router.put("/watchlists/{name}")
def put_watchlist(name: WatchlistName, body: WatchlistIn, store: StoreDep) -> WatchlistOut:
    """Create or replace a named watchlist."""
    clean = name.strip()
    if not clean:
        raise HTTPException(422, "name is empty")
    symbols = list(dict.fromkeys(s.strip().upper() for s in body.symbols if s.strip()))
    now = datetime.now(UTC)
    store.save_watchlist(clean, symbols, now)
    return WatchlistOut(name=clean, symbols=symbols, updated_at=now)


@router.delete(
    "/watchlists/{name}", status_code=204, responses={404: {"description": "No such list"}}
)
def delete_watchlist(name: WatchlistName, store: StoreDep) -> None:
    if not store.delete_watchlist(name):
        raise HTTPException(404, f"No watchlist named {name}")
