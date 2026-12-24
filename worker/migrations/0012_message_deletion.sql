-- Deleting a message for everyone marks it deleted_at. The row stays, and so does
-- the admin copy: the archive keeps what was sent (the product decision on the
-- admin archive is unchanged). Deleting a message "for me" hides it for one
-- person only and never touches anyone else's view.
CREATE TABLE IF NOT EXISTS message_deletions (
  message_id TEXT NOT NULL REFERENCES encrypted_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_message_deletions_user ON message_deletions(user_id);
