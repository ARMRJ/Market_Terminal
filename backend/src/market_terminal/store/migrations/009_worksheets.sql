-- W's worksheets: one JSON document per named sheet, owned and versioned by the front end
-- like the workspace. `position` orders the sheet tabs. `symbols` (a JSON array) repeats
-- the sheet's securities so the backend can say where a series is used without reading
-- the document.
CREATE TABLE worksheets (
    name       TEXT      PRIMARY KEY,
    position   INTEGER   NOT NULL,
    version    INTEGER   NOT NULL,
    data       TEXT      NOT NULL,
    symbols    TEXT      NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

-- Saved MON watchlists become sheets. Version 0 marks a bare symbol list; the front end
-- turns it into a sheet with the default columns the first time it opens it. The old
-- `watchlists` table is left alone, unused, so an earlier version of the app still works.
INSERT INTO worksheets
SELECT
    name,
    (row_number() OVER (ORDER BY lower(name)) - 1)::INTEGER,
    0,
    json_object('symbols', json(symbols))::TEXT,
    symbols,
    updated_at
FROM watchlists;
