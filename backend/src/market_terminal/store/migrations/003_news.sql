-- News headlines from feeds. One row per article (keyed on its link), whichever feed it
-- came from first. Timestamps are UTC (stored without zone).
CREATE TABLE news_items (
    item_id       TEXT      PRIMARY KEY,
    feed_url      TEXT      NOT NULL,
    source        TEXT      NOT NULL,
    title         TEXT      NOT NULL,
    link          TEXT      NOT NULL,
    summary       TEXT      NOT NULL DEFAULT '',
    published_at  TIMESTAMP,
    first_seen_at TIMESTAMP NOT NULL
);

-- Last fetch of each feed, successful or not: shown next to the news so a dead feed is visible.
CREATE TABLE news_feeds (
    url         TEXT      PRIMARY KEY,
    title       TEXT      NOT NULL DEFAULT '',
    last_run_at TIMESTAMP NOT NULL,
    last_ok_at  TIMESTAMP,
    items       INTEGER   NOT NULL DEFAULT 0,
    error       TEXT
);
