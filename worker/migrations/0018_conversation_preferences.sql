-- Per-member conversation preferences. Pinning keeps a chat at the top of that
-- member's list; muting stops push notifications for that member only. Both live
-- on the membership row so they follow the person, not the device.
ALTER TABLE conversation_members ADD COLUMN pinned_at TEXT;
ALTER TABLE conversation_members ADD COLUMN muted_until TEXT;
