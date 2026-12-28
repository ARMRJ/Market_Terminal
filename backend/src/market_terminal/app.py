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
from market_terminal.adapters.adsbdb import Adsbdb
from market_terminal.adapters.aerodatabox import AeroDataBox
from market_terminal.adapters.eccc import EnvironmentCanada
from market_terminal.adapters.open_meteo import OpenMeteo
from market_terminal.adapters.opensky import OpenSky
from market_terminal.adapters.rss import RssFeeds
from market_terminal.api import (
    export,
    flights,
    health,
    history,
    news,
    performance,
    portfolio,
    quotes,
    risk,
    series,
    weather,
    workspace,
)
from market_terminal.catalog import CATALOG
from market_terminal.config import Settings
from market_terminal.domain.ports import FlightSource, NewsProvider, RouteSource, SeriesProvider
from market_terminal.domain.weather import GlobalWeather, OfficialWeather, RadarSource
from market_terminal.ingest import IngestService
from market_terminal.ingest.news import NewsIngest, read_feeds_file
from market_terminal.ingest.scheduler import schedule_backup, schedule_news, start_scheduler
from market_terminal.store import SeriesStore
from market_terminal.store.backup import DailyBackup
from market_terminal.weather.service import WeatherService

TOKEN_HEADER = "X-MT-Token"

log = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    providers: dict[str, SeriesProvider] | None = None,
    flight_source: FlightSource | None = None,
    route_sources: list[RouteSource] | None = None,
    news_provider: NewsProvider | None = None,
    radar_source: RadarSource | None = None,
    official_weather: OfficialWeather | None = None,
    global_weather: GlobalWeather | None = None,
) -> FastAPI:
    """Build the app. Tests pass `providers`, `flight_source` and the other
    sources with fakes so nothing touches the network."""
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        store = SeriesStore(settings.db_path)
        sources = providers if providers is not None else default_providers()
        store.seed(CATALOG, {name: p.source_label for name, p in sources.items()})
        quote_refresh = timedelta(minutes=settings.quote_refresh_minutes)
        ingest = IngestService(
            store, sources, quote_refresh=quote_refresh, background=settings.scheduler_enabled
        )
        app.state.store = store
        app.state.settings = settings
        app.state.ingest = ingest
        app.state.backup = DailyBackup(store, settings.backup_dir)
        app.state.flights = flights.FlightFeed(
            flight_source or OpenSky(settings.opensky_client_id, settings.opensky_client_secret),
            settings.flights_min_interval_seconds,
        )
        if route_sources is not None:
            lookups = route_sources
        else:  # AeroDataBox (times) first when there's a key, then adsbdb
            lookups: list[RouteSource] = [Adsbdb()]
            if settings.aerodatabox_key:
                lookups.insert(0, AeroDataBox(settings.aerodatabox_key))
        app.state.routes = flights.RouteLookup(lookups)
        canada = EnvironmentCanada()
        app.state.radar = weather.RadarFeed(radar_source or canada)
        app.state.weather = WeatherService(
            official_weather or canada, global_weather or OpenMeteo()
        )
        app.state.news = NewsIngest(
            store,
            news_provider or RssFeeds(),
            lambda: read_feeds_file(settings.news_feeds_file),
            retention=timedelta(days=settings.news_retention_days),
        )
        scheduler = start_scheduler(ingest, quote_refresh) if settings.scheduler_enabled else None
        if scheduler is not None:
            schedule_backup(scheduler, app.state.backup)
            schedule_news(
                scheduler, app.state.news, timedelta(minutes=settings.news_refresh_minutes)
            )
        try:
            yield
        finally:
            if scheduler is not None:
                scheduler.shutdown(wait=False)
            ingest.close()
            app.state.weather.close()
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
    app.include_router(history.router, prefix="/api")
    app.include_router(export.router, prefix="/api")
    app.include_router(flights.router, prefix="/api")
    app.include_router(weather.router, prefix="/api")
    app.include_router(news.router, prefix="/api")
    app.include_router(workspace.router, prefix="/api")
    app.include_router(portfolio.router, prefix="/api")
    app.include_router(performance.router, prefix="/api")
    app.include_router(risk.router, prefix="/api")

    if settings.static_dir is not None:
        app.mount("/", StaticFiles(directory=settings.static_dir, html=True), name="ui")

    return app
