from datetime import datetime

from fastapi import APIRouter, Request
from pydantic import BaseModel

from market_terminal import __version__
from market_terminal.store.backup import DailyBackup

router = APIRouter()


class Health(BaseModel):
    status: str
    version: str


class DatabaseStatus(BaseModel):
    #: When the newest backup was made (UTC). None if there is none yet.
    last_backup: datetime | None
    #: Why the last backup attempt failed, if it did.
    backup_error: str | None
    #: Series registered twice in an old database, one message each. Normally empty.
    duplicates: list[str]


@router.get("/health")
def health() -> Health:
    return Health(status="ok", version=__version__)


@router.get("/database")
def database_status(request: Request) -> DatabaseStatus:
    backup: DailyBackup = request.app.state.backup
    return DatabaseStatus(
        last_backup=backup.last_at(),
        backup_error=backup.error,
        duplicates=request.app.state.store.duplicates,
    )
