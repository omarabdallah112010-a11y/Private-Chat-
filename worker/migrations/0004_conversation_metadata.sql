ALTER TABLE conversations ADD COLUMN title TEXT;
ALTER TABLE conversations ADD COLUMN updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE conversation_members ADD COLUMN last_read_at TEXT;

CREATE INDEX IF NOT EXISTS idx_conversations_updated
  ON conversations(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sender
  ON encrypted_messages(sender_id, created_at DESC);
