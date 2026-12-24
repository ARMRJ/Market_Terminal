-- Dividends, capital gains and splits. We calculate the adjusted close from these on read
-- (domain/adjust.py). bars.adj_close keeps the provider's figure as fetched, for checking.
CREATE TABLE corporate_actions (
    series_id  TEXT      NOT NULL,
    ex_date    DATE      NOT NULL,
    kind       TEXT      NOT NULL,  -- dividend, capital_gain, split
    value      DOUBLE    NOT NULL,  -- per share, split-adjusted; for a split, new per old share
    source     TEXT      NOT NULL,
    fetched_at TIMESTAMP NOT NULL,
    PRIMARY KEY (series_id, ex_date, kind)
);
