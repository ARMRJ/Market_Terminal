"""Workspace and worksheet tables. Mixed into SeriesStore so it shares its single DuckDB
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
class Worksheet:
    name: str
    position: int
    version: int
    data: str  # JSON, owned by the front end
    symbols: list[str]
    updated_at: datetime


class WorksheetExistsError(ValueError):
    pass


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

    def worksheets(self) -> list[Worksheet]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT name, position, version, data, symbols, updated_at FROM worksheets "
                "ORDER BY position, lower(name)"
            ).fetchall()
        return [
            Worksheet(n, p, v, d, json.loads(s), t.replace(tzinfo=UTC)) for n, p, v, d, s, t in rows
        ]

    def save_worksheet(
        self, name: str, version: int, data: str, symbols: list[str], at: datetime
    ) -> Worksheet:
        """Create or replace a sheet. A new sheet goes after the others."""
        with self._lock:
            row = self._conn.execute(
                """
                INSERT INTO worksheets
                VALUES (?, (SELECT coalesce(max(position) + 1, 0) FROM worksheets), ?, ?, ?, ?)
                ON CONFLICT (name) DO UPDATE SET
                    version = excluded.version, data = excluded.data,
                    symbols = excluded.symbols, updated_at = excluded.updated_at
                RETURNING position
                """,
                [name, version, data, json.dumps(symbols), at.astimezone(UTC).replace(tzinfo=None)],
            ).fetchone()
        assert row is not None
        return Worksheet(name, row[0], version, data, symbols, at.astimezone(UTC))

    def rename_worksheet(self, name: str, new_name: str) -> bool:
        """False if there's no such sheet; WorksheetExistsError if the new name is taken."""
        with self._lock:
            if (
                new_name != name
                and self._conn.execute(
                    "SELECT 1 FROM worksheets WHERE name = ?", [new_name]
                ).fetchone()
            ):
                raise WorksheetExistsError(f"A sheet named {new_name} already exists")
            row = self._conn.execute(
                "UPDATE worksheets SET name = ? WHERE name = ? RETURNING name", [new_name, name]
            ).fetchone()
        return row is not None

    def order_worksheets(self, names: list[str]) -> None:
        """Put the named sheets first, in this order; any others keep their order after."""
        with self._lock:
            rest = [
                r[0]
                for r in self._conn.execute(
                    "SELECT name FROM worksheets ORDER BY position, lower(name)"
                ).fetchall()
                if r[0] not in names
            ]
            for position, name in enumerate([*names, *rest]):
                self._conn.execute(
                    "UPDATE worksheets SET position = ? WHERE name = ?", [position, name]
                )

    def delete_worksheet(self, name: str) -> bool:
        with self._lock:
            row = self._conn.execute(
                "DELETE FROM worksheets WHERE name = ? RETURNING name", [name]
            ).fetchone()
        return row is not None
