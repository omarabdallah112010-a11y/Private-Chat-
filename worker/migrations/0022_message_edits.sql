-- Every earlier version of an edited message, kept so the admin archive can show
-- what a message said before someone changed it.
--
-- Additive only: a new table and two indexes, no change to any existing column,
-- so it applies to a live database with messages already in it.
CREATE TABLE IF NOT EXISTS message_edits (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  editor_id TEXT NOT NULL,
  old_ciphertext TEXT NOT NULL,
  old_nonce TEXT NOT NULL,
  old_crypto_version INTEGER,
  old_admin_ciphertext TEXT,
  old_admin_nonce TEXT,
  old_admin_salt TEXT,
  old_admin_ephemeral_public_key TEXT,
  edited_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_message_edits_message ON message_edits (message_id, edited_at);
CREATE INDEX IF NOT EXISTS idx_message_edits_conversation ON message_edits (conversation_id, edited_at);
