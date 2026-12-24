-- Private ID registry.
-- Two-digit Private IDs are the temporary scheme (Omar, Dec 2026): IDs start at
-- two digits and grow by one digit when a length runs out. Every issued ID is
-- recorded here so an ID is never handed to a second account, and so a deleted
-- or disabled account never frees its ID for reuse.
CREATE TABLE IF NOT EXISTS private_id_registry (
  private_id TEXT PRIMARY KEY,
  issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Backfill every ID that already exists, so the first generated ID can never
-- collide with an account created before this table existed.
INSERT OR IGNORE INTO private_id_registry (private_id) SELECT private_id FROM users;

-- "0" belongs to the admin account only. Generation cannot produce it (it starts
-- at two digits) and validation rejects it as a user ID; these triggers make the
-- database refuse it too, whatever code path or manual query tries.
CREATE TRIGGER IF NOT EXISTS trg_users_private_id_reserved
BEFORE INSERT ON users
WHEN NEW.private_id = '0'
BEGIN
  SELECT RAISE(ABORT, 'PRIVATE_ID_RESERVED');
END;

CREATE TRIGGER IF NOT EXISTS trg_private_id_registry_reserved
BEFORE INSERT ON private_id_registry
WHEN NEW.private_id = '0'
BEGIN
  SELECT RAISE(ABORT, 'PRIVATE_ID_RESERVED');
END;
