-- Store a second ciphertext encrypted to the primary administrator's public key.
-- The Worker never receives plaintext or the administrator's private key.
ALTER TABLE encrypted_messages ADD COLUMN admin_ciphertext BLOB;
ALTER TABLE encrypted_messages ADD COLUMN admin_nonce BLOB;
ALTER TABLE encrypted_messages ADD COLUMN admin_salt BLOB;
ALTER TABLE encrypted_messages ADD COLUMN admin_ephemeral_public_key TEXT;
CREATE INDEX IF NOT EXISTS idx_encrypted_messages_admin_archive
  ON encrypted_messages(conversation_id, created_at)
  WHERE admin_ciphertext IS NOT NULL AND deleted_at IS NULL;
