from datetime import UTC, datetime

import httpx
import pytest
import respx

from market_terminal.adapters.rss import RssFeeds, host_label, parse_date, parse_feed, plain_text
from tests.conftest import FIXTURES

URL = "https://feeds.example.com/markets.xml"


def rss() -> bytes:
    return (FIXTURES / "news_rss.xml").read_bytes()


def atom() -> bytes:
    return (FIXTURES / "news_atom.xml").read_bytes()


def test_rss_items_in_order_without_duplicates_or_unsafe_links() -> None:
    feed = parse_feed(rss())
    assert feed.title == "WSJ.com: Markets"
    assert [i.title for i in feed.items] == [
        "Stocks Rally as Fed Signals Pause",
        "Oil Slips Again",
        "No date",
    ]


def test_rss_item_fields() -> None:
    first, second, third = parse_feed(rss()).items
    assert first.link == "https://www.wsj.com/finance/stocks/stocks-rally-fed-pause-1"
    assert first.summary == "The S&P 500 rose 1.2% after the Fed's decision."
    assert first.published_at == datetime(2026, 12, 21, 19, 5, tzinfo=UTC)
    assert first.source == ""
    # Permalink guid stands in for a missing <link>; dc:date and content:encoded are read.
    assert second.link == "https://www.wsj.com/finance/commodities/oil-slips-2"
    assert second.published_at == datetime(2026, 12, 21, 18, 30, tzinfo=UTC)
    assert second.summary == "Brent fell below $70."
    assert second.source == "Reuters"
    assert third.published_at is None


def test_ids_follow_the_link() -> None:
    first = parse_feed(rss()).items[0]
    again = parse_feed(rss()).items[0]
    assert first.item_id == again.item_id and len(first.item_id) == 32


def test_atom_entries() -> None:
    feed = parse_feed(atom())
    assert feed.title == "Bank Press Releases"
    decision, speech = feed.items
    assert decision.link == "https://bank.example/press/rate-decision"  # alternate, not enclosure
    assert decision.published_at == datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
    assert decision.summary == "Rates held at 2.25%."
    assert speech.published_at == datetime(2026, 12, 9, 15, 0, tzinfo=UTC)  # no zone: UTC
    assert speech.source == "Bank Speeches"


def test_rejects_documents_that_are_not_feeds() -> None:
    with pytest.raises(ValueError, match="root element <html>"):
        parse_feed(b"<html><body>Sign in</body></html>")
    with pytest.raises(ValueError, match="not a valid"):
        parse_feed(b"not xml")


def test_entities_are_not_expanded_from_outside() -> None:
    doc = b"""<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]>
<rss><channel><title>T</title><item><title>&x;</title><link>https://a.b/c</link></item>
</channel></rss>"""
    with pytest.raises(ValueError):
        parse_feed(doc)


def test_plain_text_and_truncation() -> None:
    assert plain_text("  a <b>bold</b>\n move &amp; more ") == "a bold move & more"
    assert plain_text("abcdefghij", limit=5) == "abcd…"


def test_parse_date_formats() -> None:
    assert parse_date("Tue, 22 Dec 2026 08:00:00 GMT") == datetime(2026, 12, 22, 8, tzinfo=UTC)
    assert parse_date("2026-12-22T08:00:00-05:00") == datetime(2026, 12, 22, 13, tzinfo=UTC)
    assert parse_date("") is None and parse_date("yesterday") is None


def test_host_label() -> None:
    assert host_label("https://feeds.bloomberg.com/markets/news.rss") == "bloomberg.com"
    assert host_label("https://financialpost.com/feed") == "financialpost.com"


@respx.mock
def test_fetch_sends_a_user_agent_and_follows_redirects() -> None:
    moved = "https://feeds.example.com/v2/markets.xml"
    respx.get(URL).mock(return_value=httpx.Response(301, headers={"Location": moved}))
    final = respx.get(moved).mock(return_value=httpx.Response(200, content=rss()))
    feed = RssFeeds().fetch_feed(URL)
    assert len(feed.items) == 3
    assert "Mozilla" in final.calls.last.request.headers["User-Agent"]


@respx.mock
def test_fetch_raises_on_http_error() -> None:
    respx.get(URL).mock(return_value=httpx.Response(403))
    with pytest.raises(httpx.HTTPStatusError):
        RssFeeds().fetch_feed(URL)
