-- A status can carry several slides, like a story with more than one photo.
-- The statuses row stays the container: its kind, background, nonce and ciphertext
-- mirror slide 0 so a build that predates this table still renders something.
-- Every slide, including slide 0, lives here in display order.
CREATE TABLE IF NOT EXISTS status_slides (
  status_id TEXT NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0 AND position < 20),
  kind TEXT NOT NULL CHECK (kind IN ('text', 'image')),
  background TEXT,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  media_mime TEXT,
  media_byte_size INTEGER,
  media_nonce TEXT,
  media_crypto_version INTEGER,
  admin_salt TEXT,
  admin_ephemeral_public_key TEXT,
  admin_nonce TEXT,
  PRIMARY KEY (status_id, position)
);

-- Media chunks belong to one slide, not to the status as a whole.
CREATE TABLE IF NOT EXISTS status_slide_chunks (
  status_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  chunk_position INTEGER NOT NULL,
  ciphertext TEXT NOT NULL,
  admin_ciphertext TEXT,
  PRIMARY KEY (status_id, position, chunk_position),
  FOREIGN KEY (status_id, position) REFERENCES status_slides(status_id, position) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_status_slide_chunks_status ON status_slide_chunks(status_id, position);
