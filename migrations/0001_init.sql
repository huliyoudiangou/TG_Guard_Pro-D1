CREATE TABLE IF NOT EXISTS guard_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS guard_admin_state (
  user_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS guard_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_guard_questions_unique ON guard_questions(question, answer);
CREATE TABLE IF NOT EXISTS guard_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  question_json TEXT NOT NULL,
  expected_answer TEXT NOT NULL,
  message_id INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guard_sessions_user_chat ON guard_sessions(user_id, chat_id, status);
CREATE INDEX IF NOT EXISTS idx_guard_sessions_expiry ON guard_sessions(expires_at, status);
CREATE TABLE IF NOT EXISTS guard_members (
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  verified_at INTEGER NOT NULL,
  last_left_ts INTEGER DEFAULT 0,
  bio_checked_at INTEGER DEFAULT 0,
  watch_until INTEGER NOT NULL DEFAULT 0,
  strikes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_guard_members_bio ON guard_members(bio_checked_at);
CREATE TABLE IF NOT EXISTS guard_reputation (
  user_id TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS guard_cases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  message_id INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  resolved_by TEXT,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_guard_cases_status ON guard_cases(status, created_at DESC);
CREATE TABLE IF NOT EXISTS guard_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL DEFAULT '',
  chat_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guard_logs_created ON guard_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS guard_spam_hashes (
  hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS guard_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS guard_user_locks (
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  token TEXT NOT NULL,
  locked_until INTEGER NOT NULL,
  PRIMARY KEY (user_id, chat_id)
);
CREATE TABLE IF NOT EXISTS guard_handoffs (
  token TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guard_handoffs_session ON guard_handoffs(session_id);
