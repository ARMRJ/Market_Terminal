"""News for the NEWS screen: headlines read from the store, plus the state of each feed so
the screen can show which ones are failing. Fetching happens in NewsIngest."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel

from market_terminal.api.series import StoreDep
from market_terminal.ingest.news import NewsIngest
from market_terminal.store import SeriesStore

router = APIRouter(prefix="/news", tags=["news"])


class NewsItemOut(BaseModel):
    id: str
    title: str
    #: The article on the publisher's site (http or https only).
    link: str
    #: Who published it: the feed's label or title, or the publisher a feed names per item.
    source: str
    summary: str
    #: When the publisher dated it (UTC); None if the feed gives no date.
    published_at: datetime | None
    #: When we first fetched it (UTC).
    first_seen_at: datetime


class FeedOut(BaseModel):
    url: str
    #: The label from the feeds file, else the feed's own title once fetched.
    name: str
    last_ok_at: datetime | None
    last_run_at: datetime | None
    #: Items in the feed at the last successful fetch.
    items: int
    #: Why the last fetch failed; None if it worked or hasn't run yet.
    error: str | None


class NewsPage(BaseModel):
    items: list[NewsItemOut]
    feeds: list[FeedOut]


def get_news_ingest(request: Request) -> NewsIngest:
    return request.app.state.news


NewsDep = Annotated[NewsIngest, Depends(get_news_ingest)]


def _page(store: SeriesStore, news: NewsIngest, q: str, source: str | None, limit: int):
    statuses = store.feed_statuses()
    feeds = []
    for feed in news.feeds():
        status = statuses.get(feed.url)
        feeds.append(
            FeedOut(
                url=feed.url,
                name=feed.label or (status.title if status else "") or feed.url,
                last_ok_at=status.last_ok_at if status else None,
                last_run_at=status.last_run_at if status else None,
                items=status.items if status else 0,
                error=status.error if status else None,
            )
        )
    items = [
        NewsItemOut(
            id=n.item_id,
            title=n.title,
            link=n.link,
            source=n.source,
            summary=n.summary,
            published_at=n.published_at,
            first_seen_at=n.first_seen_at,
        )
        for n in store.news(q, source, limit)
    ]
    return NewsPage(items=items, feeds=feeds)


@router.get("")
def get_news(
    store: StoreDep,
    news: NewsDep,
    q: Annotated[str, Query(max_length=200)] = "",
    source: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 300,
) -> NewsPage:
    """Latest headlines, newest first. `q`: words that must all appear in the headline,
    summary or source. `source`: one source exactly. Feeds come from the feeds file
    (`MT_NEWS_FEEDS_FILE`, default rss_urls.txt)."""
    return _page(store, news, q, source, limit)


@router.post("/refresh")
def refresh_news(
    store: StoreDep,
    news: NewsDep,
    q: Annotated[str, Query(max_length=200)] = "",
    source: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 300,
) -> NewsPage:
    """Fetch every feed now, then answer like GET. Feed failures show in `feeds[].error`."""
    news.refresh()
    return _page(store, news, q, source, limit)
