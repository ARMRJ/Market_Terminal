"""Application settings, read from environment variables (prefix MT_) and an untracked .env."""

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MT_", env_file=".env", extra="ignore")

    # Per-session token required on every /api request. The desktop launcher generates a
    # random one at startup; an empty value disables the check (tests and `make dev` only).
    api_token: str = ""

    # Built front end to serve at "/". None means the API runs alone (dev: Vite serves the UI).
    static_dir: Path | None = None

    host: str = Field(default="127.0.0.1")
    port: int = 8765
