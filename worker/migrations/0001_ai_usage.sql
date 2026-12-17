CREATE TABLE IF NOT EXISTS ai_daily_usage (
  user_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  prompt_chars INTEGER NOT NULL DEFAULT 0 CHECK (prompt_chars >= 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_ai_daily_usage_date
ON ai_daily_usage (usage_date);
