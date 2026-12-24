-- Reply-to: a message can point at an earlier message in the same conversation.
-- Only the reference is stored; the quoted text stays encrypted in the original
-- message and is resolved on the device, so the server learns nothing new.
ALTER TABLE encrypted_messages ADD COLUMN reply_to_message_id TEXT;
CREATE INDEX IF NOT EXISTS idx_encrypted_messages_reply ON encrypted_messages(reply_to_message_id);
