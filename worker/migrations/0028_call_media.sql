-- A call is either voice or video. Rows that predate video are voice calls.
-- The value is checked in the worker rather than with a CHECK constraint:
-- SQLite cannot add a constrained column to an existing table.
ALTER TABLE calls ADD COLUMN media TEXT NOT NULL DEFAULT 'voice';
