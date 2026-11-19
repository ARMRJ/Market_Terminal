"""FastAPI application factory."""

import secrets
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from market_terminal import __version__
from market_terminal.api import health
from market_terminal.config import Settings

TOKEN_HEADER = "X-MT-Token"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    app = FastAPI(title="Market Terminal", version=__version__)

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

    if settings.static_dir is not None:
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="ui")

    return app
