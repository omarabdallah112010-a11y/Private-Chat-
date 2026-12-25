-- A message can answer a status. The reference is the only thing stored: the
-- status content is never copied into the message, and the column stays null for
-- every ordinary message. No foreign key on purpose, because a message outlives
-- the status it answered (statuses are purged after 30 days).
ALTER TABLE encrypted_messages ADD COLUMN status_id TEXT;

CREATE INDEX IF NOT EXISTS idx_encrypted_messages_status ON encrypted_messages(status_id);
