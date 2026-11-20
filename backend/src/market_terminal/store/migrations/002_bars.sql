-- Market data: series kind ("values" or "bars") and quote currency on the registry,
-- and a table of daily OHLCV bars.
ALTER TABLE series_registry ADD COLUMN kind TEXT NOT NULL DEFAULT 'values';
ALTER TABLE series_registry ADD COLUMN currency TEXT NOT NULL DEFAULT '';

-- open/high/low/close: split-adjusted (as quoted). adj_close: split- and dividend-adjusted.
CREATE TABLE bars (
    series_id  TEXT      NOT NULL,
    bar_date   DATE      NOT NULL,
    open       DOUBLE    NOT NULL,
    high       DOUBLE    NOT NULL,
    low        DOUBLE    NOT NULL,
    close      DOUBLE    NOT NULL,
    adj_close  DOUBLE    NOT NULL,
    volume     DOUBLE,
    source     TEXT      NOT NULL,
    fetched_at TIMESTAMP NOT NULL,
    PRIMARY KEY (series_id, bar_date)
);
