-- The user has dealt with the rows of this file that couldn't be read (imported them from
-- another file, or doesn't need them), so PORT stops warning about them.
ALTER TABLE import_files ADD COLUMN dismissed BOOLEAN DEFAULT false;
