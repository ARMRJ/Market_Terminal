"""News ingest: fetch every feed in the feeds file into the store. The API only reads the
store, like for series."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

from market_terminal.adapters.rss import host_label
from market_terminal.domain.models import FeedDef
from market_terminal.domain.ports import NewsProvider
from market_terminal.store import SeriesStore

log = logging.getLogger(__name__)

WORKERS = 8
#: A publication time this far past the fetch is treated as wrong (bad feed clocks).
FUTURE_SLACK = timedelta(hours=1)


def read_feeds_file(path: Path) -> list[FeedDef]:
    """One feed per line: a URL, optionally followed by a label. Blank lines and lines
    starting with # are ignored, as are duplicates. A missing file means no feeds."""
    try:
        lines = path.read_text().splitlines()
    except FileNotFoundError:
        return []
    feeds: dict[str, FeedDef] = {}
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        url, _, label = line.partition(" ")
        if url.startswith(("http://", "https://")) and url not in feeds:
            feeds[url] = FeedDef(url=url, label=label.strip())
    return list(feeds.values())


@dataclass(frozen=True)
class FeedRun:
    url: str
    new_items: int
    error: str | None


class NewsIngest:
    def __init__(
        self,
        store: SeriesStore,
        provider: NewsProvider,
        feeds: Callable[[], list[FeedDef]],
        retention: timedelta = timedelta(days=30),
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._provider = provider
        self._feeds = feeds
        self._retention = retention
        self._now = clock
        # The scheduler and the refresh button must not fetch every feed twice at once.
        self._running = threading.Lock()

    def feeds(self) -> list[FeedDef]:
        return self._feeds()

    def refresh(self) -> list[FeedRun]:
        """Fetch all feeds, a few at a time. Failures are recorded per feed, never raised.
        If a refresh is already running, waits for it instead of starting another."""
        if not self._running.acquire(blocking=False):
            with self._running:
                return []
        try:
            feeds = self._feeds()
            with ThreadPoolExecutor(max_workers=WORKERS) as pool:
                runs = list(pool.map(self._fetch, feeds))
            self._store.prune_news(self._now() - self._retention)
            return runs
        finally:
            self._running.release()

    def _fetch(self, feed: FeedDef) -> FeedRun:
        started = self._now()
        try:
            fetched = self._provider.fetch_feed(feed.url)
        except Exception as exc:  # any feed failure is recorded, not fatal
            log.warning("news feed %s failed: %s", feed.url, exc)
            error = f"{type(exc).__name__}: {exc}"
            self._store.record_feed(feed.url, started, error=error)
            return FeedRun(feed.url, 0, error)

        seen = self._now()
        items = [
            i
            if i.published_at is None or i.published_at <= seen + FUTURE_SLACK
            else replace(i, published_at=seen)
            for i in fetched.items
        ]
        source = feed.label or fetched.title or host_label(feed.url)
        new = self._store.upsert_news(feed.url, source, items, seen)
        self._store.record_feed(feed.url, seen, title=fetched.title, items=len(items), error=None)
        return FeedRun(feed.url, new, None)
