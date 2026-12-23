"""Workspace and watchlist tables. Mixed into SeriesStore so it shares its single DuckDB
connection and lock: DuckDB allows one writing connection per file."""

from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from datetime import UTC, datetime

import duckdb


@dataclass(frozen=True)
class SavedWorkspace:
    version: int
    data: str  # JSON, owned by the front end
    updated_at: datetime


@dataclass(frozen=True)
class Watchlist:
    name: str
    symbols: list[str]
    updated_at: datetime


class WorkspaceQueries:
    _conn: duckdb.DuckDBPyConnection
    _lock: threading.Lock

    def save_workspace(self, workspace_id: str, version: int, data: str, at: datetime) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO workspaces VALUES (?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET
                    version = excluded.version, data = excluded.data,
                    updated_at = excluded.updated_at
                """,
                [workspace_id, version, data, at.astimezone(UTC).replace(tzinfo=None)],
            )

    def load_workspace(self, workspace_id: str) -> SavedWorkspace | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT version, data, updated_at FROM workspaces WHERE id = ?", [workspace_id]
            ).fetchone()
        if not row:
            return None
        return SavedWorkspace(row[0], row[1], row[2].replace(tzinfo=UTC))

    def save_watchlist(self, name: str, symbols: list[str], at: datetime) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO watchlists VALUES (?, ?, ?)
                ON CONFLICT (name) DO UPDATE SET
                    symbols = excluded.symbols, updated_at = excluded.updated_at
                """,
                [name, json.dumps(symbols), at.astimezone(UTC).replace(tzinfo=None)],
            )

    def watchlists(self) -> list[Watchlist]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT name, symbols, updated_at FROM watchlists ORDER BY lower(name)"
            ).fetchall()
        return [Watchlist(n, json.loads(s), t.replace(tzinfo=UTC)) for n, s, t in rows]

    def delete_watchlist(self, name: str) -> bool:
        with self._lock:
            row = self._conn.execute(
                "DELETE FROM watchlists WHERE name = ? RETURNING name", [name]
            ).fetchone()
        return row is not None
