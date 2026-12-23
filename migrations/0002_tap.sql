-- A shift opened by tapping on the website. Nothing reports in between, so it must not end for being quiet.
ALTER TABLE shifts ADD COLUMN tap INTEGER NOT NULL DEFAULT 0;
