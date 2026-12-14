-- Change 2.5 (amended): bounded endpoint recovery.
-- A temporary failure is a cooldown that ends in one recovery probe, so the endpoint needs its own
-- failure clock and probe ledger. Provider-wide quota exhaustion stays in provider_quota_blocks and
-- is never lifted by anything recorded here.
ALTER TABLE model_endpoints ADD COLUMN last_failure_at TEXT;
ALTER TABLE model_endpoints ADD COLUMN probe_state TEXT NOT NULL DEFAULT 'idle';
ALTER TABLE model_endpoints ADD COLUMN last_probe_at TEXT;
ALTER TABLE model_endpoints ADD COLUMN probe_window_start TEXT;
ALTER TABLE model_endpoints ADD COLUMN probe_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS endpoint_probe_log (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_probe_log_endpoint ON endpoint_probe_log(endpoint_id, created_at DESC);
