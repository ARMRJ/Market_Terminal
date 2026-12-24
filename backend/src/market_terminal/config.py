"""Application settings, read from environment variables (prefix MT_) and an untracked .env."""

from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# backend/src/market_terminal/config.py -> repository root
REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MT_", env_file=".env", extra="ignore")

    # Per-session token required on every /api request. The desktop launcher generates a
    # random one at startup; an empty value disables the check (tests and `make dev` only).
    api_token: str = ""

    # Built front end to serve at "/". None means the API runs alone (dev: Vite serves the UI).
    static_dir: Path | None = None

    host: str = Field(default="127.0.0.1")
    port: int = 8765

    # Local store. Private data lives here too later (trades), so it is gitignored.
    data_dir: Path = REPO_ROOT / "data"

    # Background ingest: a daily schedule, a catch-up at startup, and an update when a screen
    # opens a series that may be missing data (ingest/freshness.py decides).
    scheduler_enabled: bool = True
    # How old prices may get while a screen shows them (stocks, ETFs, crypto, ...).
    quote_refresh_minutes: float = 5

    # NEWS: RSS/Atom feeds to follow, one URL per line (optionally followed by a label).
    # Re-read on every fetch, so edits apply without a restart.
    news_feeds_file: Path = REPO_ROOT / "rss_urls.txt"
    news_refresh_minutes: float = 10
    # Headlines older than this are deleted.
    news_retention_days: float = 30

    # FLY: OpenSky Network API client (free account -> Account -> API client). Optional:
    # without it requests are anonymous (about 400 credits a day, 10 s resolution).
    opensky_client_id: str = ""
    opensky_client_secret: str = ""
    # Fetch each map area at most this often (seconds). Never below the source's own
    # resolution (10 s anonymous, 5 s with a client); raise it to save credits.
    flights_min_interval_seconds: float | None = None
    # FLY details: AeroDataBox (RapidAPI) key for takeoff/landing times. Optional: without it
    # only the route (from adsbdb) and a speed-based arrival estimate are shown. Any of these
    # names works, in the environment or .env.
    aerodatabox_key: str = Field(
        default="",
        validation_alias=AliasChoices(
            "MT_AERODATABOX_KEY", "AERODATABOX_API_KEY", "AERODATABOX_KEY", "RAPIDAPI_KEY"
        ),
    )

    # PORT: broker exports to import with "Import folder" (or upload them in PORT). The
    # folder is gitignored. Imported originals are archived under data/imports.
    broker_import_dir: Path = REPO_ROOT / "imports"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "market.duckdb"

    @property
    def backup_dir(self) -> Path:
        return self.data_dir / "backups"

    @property
    def import_archive_dir(self) -> Path:
        return self.data_dir / "imports"
