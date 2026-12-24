-- Typing indicator. A row per person per conversation, refreshed while they type
-- and ignored once it goes stale, so there is nothing to clean up.
CREATE TABLE IF NOT EXISTS conversation_typing (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (conversation_id, user_id)
);
