"""Application settings, read from environment variables (prefix MT_) and an untracked .env."""

from pathlib import Path

from pydantic import Field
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

    # Background ingest: a daily schedule plus a catch-up at startup for stale series.
    scheduler_enabled: bool = True
    stale_after_hours: float = 12
    # How often series shown in MON are re-fetched from their provider (bar series only).
    quote_refresh_minutes: float = 5

    @property
    def db_path(self) -> Path:
        return self.data_dir / "market.duckdb"
