-- An account's history is readable only with the identity key, and that key
-- lived on one phone with no copy anywhere. A lost phone therefore took the
-- account with it: /v1/me/key/reset refuses to replace a key once the account
-- has messages, which is correct but leaves nothing to recover from.
--
-- This table holds the identity key wrapped on the device with a key derived
-- from a recovery code the owner writes down. Every column here is ciphertext
-- or public data: the server never sees the recovery code, the wrapping key or
-- the private key, so a dump of this table opens nothing on its own.
CREATE TABLE IF NOT EXISTS user_identity_key_backups (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  salt TEXT NOT NULL,
  iv TEXT NOT NULL,
  kdf TEXT NOT NULL DEFAULT 'PBKDF2-SHA256',
  kdf_iterations INTEGER NOT NULL,
  public_key_jwk TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
