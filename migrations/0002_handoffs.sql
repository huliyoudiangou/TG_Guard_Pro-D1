CREATE TABLE IF NOT EXISTS guard_handoffs (
  token TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guard_handoffs_session ON guard_handoffs(session_id);
