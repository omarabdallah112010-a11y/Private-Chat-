CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique ON users(username COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_users_private_id ON users(private_id);
