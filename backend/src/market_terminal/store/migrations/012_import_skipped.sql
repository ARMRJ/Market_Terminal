-- Rows of an imported file that couldn't be read, kept so PORT can say so: a missing deposit
-- would otherwise go unnoticed. NULL: imported before this was recorded, so unknown.
ALTER TABLE import_files ADD COLUMN skipped TEXT;  -- JSON: ["export.csv, line 3: ...", ...]
