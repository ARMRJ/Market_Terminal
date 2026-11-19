-- Series registry: our provider-independent id mapped to a provider and its own code.
CREATE TABLE series_registry (
    series_id     TEXT PRIMARY KEY,
    provider      TEXT NOT NULL,
    provider_code TEXT NOT NULL,
    title         TEXT NOT NULL,
    unit          TEXT NOT NULL DEFAULT '',
    frequency     TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT ''
);

-- One value per series per date. Every value records where it came from and when we got it.
-- Timestamps are UTC (stored without zone).
CREATE TABLE observations (
    series_id  TEXT   NOT NULL,
    obs_date   DATE   NOT NULL,
    value      DOUBLE NOT NULL,
    source     TEXT   NOT NULL,
    fetched_at TIMESTAMP NOT NULL,
    PRIMARY KEY (series_id, obs_date)
);

-- Every ingest attempt, successful or not: feeds the health screen.
CREATE TABLE ingest_runs (
    series_id   TEXT      NOT NULL,
    started_at  TIMESTAMP NOT NULL,
    finished_at TIMESTAMP NOT NULL,
    status      TEXT      NOT NULL,
    rows        INTEGER   NOT NULL,
    error       TEXT
);
