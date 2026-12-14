-- Failed passcode attempts, counted per hashed address in a fixed window. A Worker isolate is
-- thrown away constantly, so an in-memory counter would reset the limit at will.
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  last_failure_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_window ON login_attempts (window_start);
