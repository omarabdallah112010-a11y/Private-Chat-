-- Group key rotation: the group key gets a version, every message records the
-- version it was encrypted with, and the version history is kept so a removed
-- member cannot read anything sent after they left.
--
-- Additive only: one new column with a default, one new table, one backfill.
-- Existing messages and envelopes are all version 1, which is what they are.
ALTER TABLE encrypted_messages ADD COLUMN key_version INTEGER NOT NULL DEFAULT 1;

-- Set when someone leaves and cleared once a rotation actually covers the group,
-- so the owner is told when a departed member still holds the live key.
ALTER TABLE conversations ADD COLUMN key_rotation_pending INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS conversation_key_versions (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  key_version     INTEGER NOT NULL,
  created_by      TEXT NOT NULL REFERENCES users(id),
  reason          TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  PRIMARY KEY (conversation_id, key_version)
);

CREATE INDEX IF NOT EXISTS idx_key_versions_conversation
  ON conversation_key_versions (conversation_id, key_version);

-- Every conversation that already has envelopes starts its history at version 1.
INSERT OR IGNORE INTO conversation_key_versions (conversation_id, key_version, created_by, reason)
SELECT conversation_id, 1, MIN(sender_id), 'initial'
FROM conversation_key_envelopes
GROUP BY conversation_id;
