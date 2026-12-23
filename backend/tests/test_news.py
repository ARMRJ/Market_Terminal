"""News ingest and the /api/news endpoints, with a fake feed provider."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from market_terminal.app import create_app
from market_terminal.config import Settings
from market_terminal.domain.models import FeedDef, FetchedFeed, NewsItem
from market_terminal.ingest.news import NewsIngest, read_feeds_file
from market_terminal.store import SeriesStore

NOW = datetime(2026, 12, 22, 15, 0, tzinfo=UTC)
WSJ = "https://feeds.example.com/wsj.xml"
GOOGLE = "https://news.example.com/search.xml"
DEAD = "https://dead.example.com/rss"


def item(n: int, hours_ago: float | None, source: str = "", title: str = "") -> NewsItem:
    return NewsItem(
        item_id=f"id{n}",
        title=title or f"Story {n}",
        link=f"https://example.com/{n}",
        source=source,
        summary=f"Summary {n}",
        published_at=NOW - timedelta(hours=hours_ago) if hours_ago is not None else None,
    )


class FakeFeeds:
    name = "rss"

    def __init__(self) -> None:
        self.feeds: dict[str, FetchedFeed] = {
            WSJ: FetchedFeed("WSJ.com: Markets", [item(1, 1, title="Fed holds rates"), item(2, 3)]),
            GOOGLE: FetchedFeed(
                "stock market - Google News",
                [item(3, 2, source="Reuters"), item(1, 1, title="Fed holds rates")],
            ),
        }
        self.calls: list[str] = []

    def fetch_feed(self, url: str) -> FetchedFeed:
        self.calls.append(url)
        if url not in self.feeds:
            raise ConnectionError("connection refused")
        return self.feeds[url]


@pytest.fixture
def store() -> Iterator[SeriesStore]:
    s = SeriesStore(":memory:")
    yield s
    s.close()


def ingest_for(store: SeriesStore, provider: FakeFeeds, feeds: list[FeedDef]) -> NewsIngest:
    return NewsIngest(store, provider, lambda: feeds, timedelta(days=30), clock=lambda: NOW)


def test_feeds_file(tmp_path: Path) -> None:
    path = tmp_path / "feeds.txt"
    path.write_text(f"# markets\n{WSJ}  WSJ Markets\n\n{GOOGLE}\n{WSJ}\nnot-a-url\n  {DEAD}  \n")
    assert read_feeds_file(path) == [
        FeedDef(WSJ, "WSJ Markets"),
        FeedDef(GOOGLE, ""),
        FeedDef(DEAD, ""),
    ]
    assert read_feeds_file(tmp_path / "missing.txt") == []


def test_refresh_stores_each_story_once_newest_first(store: SeriesStore) -> None:
    ingest = ingest_for(store, FakeFeeds(), [FeedDef(WSJ, "WSJ Markets"), FeedDef(GOOGLE)])
    runs = ingest.refresh()
    assert sum(r.new_items for r in runs) == 3
    news = store.news()
    assert [n.item_id for n in news] == ["id1", "id3", "id2"]
    # Label from the feeds file beats the feed title; a publisher named per item wins.
    assert {n.item_id: n.source for n in news} == {
        "id1": "WSJ Markets",
        "id2": "WSJ Markets",
        "id3": "Reuters",
    }


def test_refresh_again_adds_nothing(store: SeriesStore) -> None:
    ingest = ingest_for(store, FakeFeeds(), [FeedDef(WSJ)])
    ingest.refresh()
    assert sum(r.new_items for r in ingest.refresh()) == 0
    assert len(store.news()) == 2


def test_failing_feed_is_recorded_and_others_still_load(store: SeriesStore) -> None:
    ingest = ingest_for(store, FakeFeeds(), [FeedDef(DEAD), FeedDef(WSJ)])
    runs = ingest.refresh()
    assert runs[0].error == "ConnectionError: connection refused"
    statuses = store.feed_statuses()
    assert statuses[DEAD].error and statuses[DEAD].last_ok_at is None
    assert statuses[WSJ].error is None and statuses[WSJ].items == 2
    assert statuses[WSJ].title == "WSJ.com: Markets"
    assert len(store.news()) == 2


def test_failure_keeps_last_good_fetch(store: SeriesStore) -> None:
    provider = FakeFeeds()
    ingest = ingest_for(store, provider, [FeedDef(WSJ)])
    ingest.refresh()
    del provider.feeds[WSJ]
    ingest.refresh()
    status = store.feed_statuses()[WSJ]
    assert status.error and status.last_ok_at == NOW and status.items == 2
    assert status.title == "WSJ.com: Markets"


def test_future_dates_are_clamped_and_old_items_pruned(store: SeriesStore) -> None:
    provider = FakeFeeds()
    provider.feeds[WSJ] = FetchedFeed("W", [item(1, -48), item(2, 24 * 40), item(3, None)])
    ingest_for(store, provider, [FeedDef(WSJ)]).refresh()
    news = {n.item_id: n for n in store.news()}
    assert news["id1"].published_at == NOW
    assert "id2" not in news  # older than the 30-day retention
    assert news["id3"].published_at is None and news["id3"].first_seen_at == NOW


def test_search_and_source_filter(store: SeriesStore) -> None:
    ingest_for(store, FakeFeeds(), [FeedDef(WSJ), FeedDef(GOOGLE)]).refresh()
    assert [n.item_id for n in store.news("fed RATES")] == ["id1"]
    assert [n.item_id for n in store.news("summary 3")] == ["id3"]
    assert [n.item_id for n in store.news("reuters")] == ["id3"]
    assert [n.item_id for n in store.news(source="Reuters")] == ["id3"]
    assert store.news("100%") == []
    assert len(store.news(limit=1)) == 1


# -- API -------------------------------------------------------------------------------


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    feeds_file = tmp_path / "rss_urls.txt"
    feeds_file.write_text(f"{WSJ} WSJ Markets\n{DEAD}\n")
    settings = Settings(data_dir=tmp_path, scheduler_enabled=False, news_feeds_file=feeds_file)
    app = create_app(settings, providers={}, news_provider=FakeFeeds())
    with TestClient(app) as test_client:
        yield test_client


def test_news_before_any_fetch_lists_feeds(client: TestClient) -> None:
    page = client.get("/api/news").json()
    assert page["items"] == []
    assert [(f["url"], f["name"], f["last_ok_at"]) for f in page["feeds"]] == [
        (WSJ, "WSJ Markets", None),
        (DEAD, DEAD, None),
    ]


def test_refresh_then_read(client: TestClient) -> None:
    page = client.post("/api/news/refresh").json()
    assert [i["title"] for i in page["items"]] == ["Fed holds rates", "Story 2"]
    first = page["items"][0]
    assert first["source"] == "WSJ Markets" and first["link"] == "https://example.com/1"
    assert first["summary"] == "Summary 1" and first["published_at"].startswith("2026-12-22T14")
    dead = page["feeds"][1]
    assert dead["error"] == "ConnectionError: connection refused" and dead["items"] == 0

    assert [i["id"] for i in client.get("/api/news", params={"q": "fed"}).json()["items"]] == [
        "id1"
    ]
    assert len(client.get("/api/news", params={"limit": 1}).json()["items"]) == 1
    assert client.get("/api/news", params={"limit": 0}).status_code == 422
