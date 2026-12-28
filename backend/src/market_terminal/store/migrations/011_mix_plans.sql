-- Not used any more: PORT's Mix page was removed (2026-12-28). Kept because databases that
-- have this migration count on its number.
-- One plan per account (risk level, limits, views, own weights), a JSON
-- document owned and versioned by the front end like a worksheet.
CREATE TABLE mix_plans (
    account    TEXT      PRIMARY KEY,
    version    INTEGER   NOT NULL,
    data       TEXT      NOT NULL,
    updated_at TIMESTAMP NOT NULL  -- UTC
);
