"""News tables (headlines and feed status). Mixed into SeriesStore so it shares its single
DuckDB connection and lock: DuckDB allows one writing connection per file."""

from __future__ import annotations

import threading
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime

import duckdb

from market_terminal.domain.models import NewsItem


def _to_db(ts: datetime | None) -> datetime | None:
    return ts.astimezone(UTC).replace(tzinfo=None) if ts else None


def _from_db(ts: datetime | None) -> datetime | None:
    return ts.replace(tzinfo=UTC) if ts else None


@dataclass(frozen=True)
class StoredNews:
    item_id: str
    feed_url: str
    source: str
    title: str
    link: str
    summary: str
    published_at: datetime | None
    first_seen_at: datetime


@dataclass(frozen=True)
class FeedStatus:
    url: str
    title: str
    last_run_at: datetime
    last_ok_at: datetime | None
    items: int
    error: str | None


class NewsQueries:
    _conn: duckdb.DuckDBPyConnection
    _lock: threading.Lock

    def upsert_news(
        self, feed_url: str, source: str, items: Iterable[NewsItem], seen_at: datetime
    ) -> int:
        """Store items; an article already stored keeps its feed, source and first-seen
        time, and gets the latest title and summary. Returns how many items were new."""
        rows = [
            (
                i.item_id,
                feed_url,
                i.source or source,
                i.title,
                i.link,
                i.summary,
                _to_db(i.published_at),
                _to_db(seen_at),
            )
            for i in items
        ]
        if not rows:
            return 0
        with self._lock:
            before = self._count()
            self._conn.executemany(
                """
                INSERT INTO news_items VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (item_id) DO UPDATE SET
                    title = excluded.title, summary = excluded.summary,
                    published_at = coalesce(excluded.published_at, news_items.published_at)
                """,
                rows,
            )
            return self._count() - before

    def _count(self) -> int:
        row = self._conn.execute("SELECT count(*) FROM news_items").fetchone()
        return row[0] if row else 0

    def news(
        self, query: str = "", source: str | None = None, limit: int = 200
    ) -> list[StoredNews]:
        """Newest first (publication time, or first seen when the feed gives none). Every
        word of `query` must appear in the title, summary or source, case ignored."""
        where = ["(?::TEXT IS NULL OR source = ?::TEXT)"]
        params: list[object] = [source, source]
        for word in query.split():
            where.append("contains(lower(title || ' ' || summary || ' ' || source), ?)")
            params.append(word.lower())
        params.append(limit)
        with self._lock:
            rows = self._conn.execute(
                f"""
                SELECT item_id, feed_url, source, title, link, summary, published_at,
                       first_seen_at
                FROM news_items
                WHERE {" AND ".join(where)}
                ORDER BY coalesce(published_at, first_seen_at) DESC, item_id
                LIMIT ?
                """,
                params,
            ).fetchall()
        return [
            StoredNews(iid, feed, src, title, link, summary, _from_db(pub), _from_db(seen) or seen)
            for iid, feed, src, title, link, summary, pub, seen in rows
        ]

    def prune_news(self, before: datetime) -> None:
        """Forget items older than `before` (by publication time, or first seen)."""
        with self._lock:
            self._conn.execute(
                "DELETE FROM news_items WHERE coalesce(published_at, first_seen_at) < ?",
                [_to_db(before)],
            )

    def record_feed(
        self, url: str, ran_at: datetime, *, title: str = "", items: int = 0, error: str | None
    ) -> None:
        """Note a fetch of `url`. A failure keeps the last good title and time."""
        ok_at = None if error else _to_db(ran_at)
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO news_feeds VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (url) DO UPDATE SET
                    title = CASE WHEN excluded.error IS NULL THEN excluded.title
                                 ELSE news_feeds.title END,
                    last_run_at = excluded.last_run_at,
                    last_ok_at = coalesce(excluded.last_ok_at, news_feeds.last_ok_at),
                    items = CASE WHEN excluded.error IS NULL THEN excluded.items
                                 ELSE news_feeds.items END,
                    error = excluded.error
                """,
                [url, title, _to_db(ran_at), ok_at, items, error],
            )

    def feed_statuses(self) -> dict[str, FeedStatus]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT url, title, last_run_at, last_ok_at, items, error FROM news_feeds"
            ).fetchall()
        return {
            url: FeedStatus(url, title, _from_db(run) or run, _from_db(ok), n, err)
            for url, title, run, ok, n, err in rows
        }
