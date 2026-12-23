"""News from RSS 2.0, RSS 1.0 (RDF) and Atom feeds, parsed with the standard library.

Feeds are untrusted input: links that aren't http(s) are dropped, HTML in titles and
summaries is reduced to plain text, and the XML parser (expat) neither fetches external
entities nor expands entity bombs. Elements are matched by local name, so namespaced
variants (dc:date, atom:link, rdf items) need no special cases.
"""

from __future__ import annotations

import hashlib
import html
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlparse

import httpx

from market_terminal.domain.models import FetchedFeed, NewsItem

TIMEOUT_S = 15
MAX_BYTES = 5_000_000
SUMMARY_CHARS = 400
# Some publishers refuse requests without a browser-like User-Agent.
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 rss-reader/1.0"

_TAG = re.compile(r"<[^>]*>")
_SPACE = re.compile(r"\s+")


class RssFeeds:
    name = "rss"

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(
            timeout=TIMEOUT_S,
            follow_redirects=True,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml",
            },
        )

    def fetch_feed(self, url: str) -> FetchedFeed:
        response = self._client.get(url)
        response.raise_for_status()
        if len(response.content) > MAX_BYTES:
            raise ValueError(f"feed is larger than {MAX_BYTES // 1_000_000} MB")
        return parse_feed(response.content)


# -- parsing ---------------------------------------------------------------------------


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _child(el: ET.Element, name: str) -> ET.Element | None:
    return next((c for c in el if _local(c.tag) == name), None)


def _children(el: ET.Element, name: str) -> list[ET.Element]:
    return [c for c in el if _local(c.tag) == name]


def _text(el: ET.Element, *names: str) -> str:
    """Text of the first child among `names` that has some."""
    for name in names:
        child = _child(el, name)
        if child is not None:
            text = "".join(child.itertext()).strip()
            if text:
                return text
    return ""


def plain_text(raw: str, limit: int | None = None) -> str:
    """HTML or escaped HTML reduced to one line of plain text."""
    text = html.unescape(_TAG.sub(" ", html.unescape(raw)))
    text = _SPACE.sub(" ", _TAG.sub(" ", text)).strip()
    if limit is not None and len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


def parse_date(raw: str) -> datetime | None:
    """RFC 822 (RSS) or ISO 8601 (Atom, dc:date), as UTC. No zone means UTC."""
    raw = raw.strip()
    if not raw:
        return None
    parsed: datetime | None
    try:
        parsed = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        try:
            parsed = datetime.fromisoformat(raw)
        except ValueError:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _safe_link(raw: str) -> str:
    link = raw.strip()
    parsed = urlparse(link)
    return link if parsed.scheme in ("http", "https") and parsed.netloc else ""


def item_id(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()[:32]


def _rss_item(el: ET.Element) -> NewsItem | None:
    title = plain_text(_text(el, "title"))
    guid = _child(el, "guid")
    link = _safe_link(_text(el, "link"))
    if not link and guid is not None and guid.get("isPermaLink", "true") == "true":
        link = _safe_link(guid.text or "")
    if not title or not link:
        return None
    return NewsItem(
        item_id=item_id(link),
        title=title,
        link=link,
        source=plain_text(_text(el, "source")),
        summary=plain_text(_text(el, "description", "encoded"), SUMMARY_CHARS),
        published_at=parse_date(_text(el, "pubDate", "date", "published", "updated")),
    )


def _atom_link(el: ET.Element) -> str:
    links = _children(el, "link")
    preferred = [link for link in links if link.get("rel", "alternate") == "alternate"]
    for link in preferred + links:
        href = _safe_link(link.get("href", ""))
        if href:
            return href
    return ""


def _atom_entry(el: ET.Element) -> NewsItem | None:
    title = plain_text(_text(el, "title"))
    link = _atom_link(el)
    if not title or not link:
        return None
    source = _child(el, "source")
    return NewsItem(
        item_id=item_id(link),
        title=title,
        link=link,
        source=plain_text(_text(source, "title")) if source is not None else "",
        summary=plain_text(_text(el, "summary", "content"), SUMMARY_CHARS),
        published_at=parse_date(_text(el, "published", "updated", "issued")),
    )


def parse_feed(content: bytes) -> FetchedFeed:
    """Items of an RSS or Atom document, without duplicates, in feed order."""
    try:
        root = ET.fromstring(content)
    except ET.ParseError as exc:
        raise ValueError(f"not a valid RSS/Atom feed: {exc}") from exc

    kind = _local(root.tag)
    if kind == "feed":
        title = plain_text(_text(root, "title"))
        items = [_atom_entry(e) for e in _children(root, "entry")]
    elif kind in ("rss", "RDF"):
        channel = _child(root, "channel")
        title = plain_text(_text(channel, "title")) if channel is not None else ""
        # RSS 2.0 puts items in <channel>; RSS 1.0 puts them next to it.
        elements = _children(channel, "item") if channel is not None else []
        items = [_rss_item(e) for e in elements + _children(root, "item")]
    else:
        raise ValueError(f"not an RSS/Atom feed (root element <{kind}>)")

    unique: dict[str, NewsItem] = {}
    for item in items:
        if item is not None:
            unique.setdefault(item.item_id, item)
    return FetchedFeed(title=title, items=list(unique.values()))


def host_label(url: str) -> str:
    """A fallback source name from a URL: "feeds.bloomberg.com" -> "bloomberg.com"."""
    host = urlparse(url).hostname or url
    parts = host.split(".")
    return ".".join(parts[-2:]) if len(parts) > 2 else host
