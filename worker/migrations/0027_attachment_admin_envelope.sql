-- The administrator copy of an attachment needs the same key material a message
-- copy already carries: the HKDF salt, the sender's ephemeral public key and the
-- AES-GCM nonce. Until now only the sealed chunks were stored, so the admin
-- archive could not open any media. Additive and nullable on purpose: rows that
-- predate this migration keep NULL, which the archive reports as unreadable
-- instead of pretending the image can be opened.
ALTER TABLE message_attachments ADD COLUMN admin_salt TEXT;
ALTER TABLE message_attachments ADD COLUMN admin_ephemeral_public_key TEXT;
ALTER TABLE message_attachments ADD COLUMN admin_nonce TEXT;
