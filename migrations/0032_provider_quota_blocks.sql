-- Phase 3.4: a provider-wide quota exhaustion is remembered for the window it applies to, so no
-- later call retries a provider that already told us its account quota is spent.
CREATE TABLE IF NOT EXISTS provider_quota_blocks (
  provider TEXT NOT NULL,
  window TEXT NOT NULL,
  window_key TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  blocked_at TEXT NOT NULL,
  PRIMARY KEY (provider, window, window_key)
);
