-- Media on D1. A file is encrypted once on the device, then split into base64
-- chunks so no single row or statement approaches the D1 limits (2 MB per row,
-- 100 KB per statement). The admin copy of the same bytes is stored alongside,
-- exactly like a message body, so the archive rule is unchanged.
CREATE TABLE IF NOT EXISTS message_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES encrypted_messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  nonce TEXT NOT NULL,
  crypto_version INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_message_attachments_message ON message_attachments(message_id);

CREATE TABLE IF NOT EXISTS attachment_chunks (
  attachment_id TEXT NOT NULL REFERENCES message_attachments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  ciphertext TEXT NOT NULL,
  admin_ciphertext TEXT,
  PRIMARY KEY (attachment_id, position)
);
