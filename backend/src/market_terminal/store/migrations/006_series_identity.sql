-- Who supplies the series ("Bank of Canada"), known before the first fetch.
ALTER TABLE series_registry ADD COLUMN source_name TEXT DEFAULT '';
-- When the whole history was last downloaded (UTC). NULL: not since this was tracked.
ALTER TABLE series_registry ADD COLUMN history_fetched_at TIMESTAMP;
-- The series now comes from another source: replace its stored data on the next fetch.
ALTER TABLE series_registry ADD COLUMN replace_data BOOLEAN DEFAULT false;

-- Values a provider later changed: what we had, when we fetched it and when it was replaced.
CREATE TABLE observation_revisions (
    series_id   TEXT      NOT NULL,
    obs_date    DATE      NOT NULL,
    old_value   DOUBLE    NOT NULL,
    source      TEXT      NOT NULL,
    fetched_at  TIMESTAMP NOT NULL,
    replaced_at TIMESTAMP NOT NULL
);
-- The unique indexes on series_registry are created in code (SeriesStore._ensure_unique),
-- because an existing database may hold duplicates and must still open.
