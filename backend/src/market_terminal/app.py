"""FastAPI application factory."""

import logging
import secrets
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import timedelta

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from market_terminal import __version__
from market_terminal.adapters import default_providers
from market_terminal.api import health, quotes, series
from market_terminal.catalog import CATALOG
from market_terminal.config import Settings
from market_terminal.domain.ports import SeriesProvider
from market_terminal.ingest import IngestService
from market_terminal.ingest.scheduler import start_scheduler
from market_terminal.store import SeriesStore

TOKEN_HEADER = "X-MT-Token"

log = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    providers: dict[str, SeriesProvider] | None = None,
) -> FastAPI:
    """Build the app. Tests pass `providers` with fakes so nothing touches the network."""
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        store = SeriesStore(settings.db_path)
        for definition in CATALOG:
            store.upsert_series(definition)
        ingest = IngestService(store, providers if providers is not None else default_providers())
        app.state.store = store
        app.state.ingest = ingest
        scheduler = (
            start_scheduler(
                ingest,
                stale_after=timedelta(hours=settings.stale_after_hours),
                quote_refresh=timedelta(minutes=settings.quote_refresh_minutes),
            )
            if settings.scheduler_enabled
            else None
        )
        try:
            yield
        finally:
            if scheduler is not None:
                scheduler.shutdown(wait=False)
            store.close()

    app = FastAPI(title="Market Terminal", version=__version__, lifespan=lifespan)

    @app.middleware("http")
    async def require_token(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # Any website open in a browser can send requests to localhost, so every API call
        # must carry the per-session token that only our own window knows.
        if settings.api_token and request.url.path.startswith("/api"):
            sent = request.headers.get(TOKEN_HEADER, "")
            if not secrets.compare_digest(sent, settings.api_token):
                return JSONResponse({"detail": "invalid or missing token"}, status_code=401)
        return await call_next(request)

    app.include_router(health.router, prefix="/api")
    app.include_router(series.router, prefix="/api")
    app.include_router(quotes.router, prefix="/api")

    if settings.static_dir is not None:
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="ui")

    return app
