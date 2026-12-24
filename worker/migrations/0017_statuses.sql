-- Status / story posts: a text or one photo, visible to the author's contacts,
-- gone after 24 hours. Content is encrypted once with a per-status content key;
-- that key is wrapped for each contact (ECDH) and for the admin archive, exactly
-- like message bodies, so the archive rule does not change.
CREATE TABLE IF NOT EXISTS statuses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'image')),
  background TEXT,
  -- The text (or the caption of a photo) encrypted with the per-status key.
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  -- Deleting a status hides it from everyone but keeps the admin copy, the same
  -- way delete-for-everyone works for messages.
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_statuses_user ON statuses(user_id, expires_at);

CREATE TABLE IF NOT EXISTS status_keys (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  recipient_id TEXT NOT NULL,
  salt TEXT NOT NULL,
  ephemeral_public_key TEXT NOT NULL,
  nonce TEXT NOT NULL,
  wrapped_key TEXT NOT NULL,
  PRIMARY KEY (status_id, recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_status_keys_recipient ON status_keys(recipient_id);

CREATE TABLE IF NOT EXISTS status_media (
  status_id TEXT PRIMARY KEY REFERENCES statuses(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  nonce TEXT NOT NULL,
  crypto_version INTEGER NOT NULL,
  admin_salt TEXT,
  admin_ephemeral_public_key TEXT,
  admin_nonce TEXT
);

CREATE TABLE IF NOT EXISTS status_media_chunks (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  ciphertext TEXT NOT NULL,
  admin_ciphertext TEXT,
  PRIMARY KEY (status_id, position)
);

CREATE TABLE IF NOT EXISTS status_views (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  viewer_id TEXT NOT NULL,
  viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (status_id, viewer_id)
);
