-- Shared provider pool: one semaphore across every provider and every role, so the account is never
-- asked for more concurrent calls than the free tier tolerates.
CREATE TABLE IF NOT EXISTS pool_slots (
  slot_id TEXT PRIMARY KEY,
  pool TEXT NOT NULL,
  lane TEXT NOT NULL,
  run_id TEXT,
  agent_run_id TEXT,
  acquired_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pool_slots_live ON pool_slots (pool, lane, released_at);

-- Error class per attempt, so the failover decision is auditable instead of inferred from a message.
ALTER TABLE provider_attempts ADD COLUMN error_class TEXT;

-- Ordered activity log: primary selected, primary failed or exhausted, backup selected, backup completed.
CREATE TABLE IF NOT EXISTS provider_activity_log (
  activity_id TEXT PRIMARY KEY,
  run_id TEXT,
  agent_run_id TEXT,
  attempt_number INTEGER,
  stage TEXT NOT NULL,
  provider TEXT,
  model_id TEXT,
  endpoint_id TEXT,
  error_class TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_run ON provider_activity_log (run_id, created_at);
