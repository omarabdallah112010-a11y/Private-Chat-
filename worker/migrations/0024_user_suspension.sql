-- A temporary suspension has an end time; a permanent ban keeps disabled_at.
-- Both leave the account's data in place so it can be restored.
ALTER TABLE users ADD COLUMN suspended_until TEXT;
