-- Profile fields that other people can actually see, and the read-receipt switch.
-- The profile used to live only in the device vault, so a name or photo the user
-- changed never reached anyone else.
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN about TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;

-- Read receipts default to on, like every messenger. NULL on the membership row
-- means "follow the account setting"; 0 or 1 overrides it for that one chat.
ALTER TABLE users ADD COLUMN read_receipts INTEGER NOT NULL DEFAULT 1;
ALTER TABLE conversation_members ADD COLUMN read_receipts INTEGER;
