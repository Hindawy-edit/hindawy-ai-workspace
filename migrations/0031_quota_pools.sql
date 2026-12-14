-- Phase 3.1/3.2: provider-wide quota pools with atomic reservations.
--
-- One row per provider, metric and window. The reservation is a conditional UPDATE, so two
-- concurrent Workers cannot both read a count and both pass: exactly one of them moves the
-- counter, and the other sees changes = 0 and is rejected before any provider HTTP request.
CREATE TABLE IF NOT EXISTS quota_buckets (
  provider TEXT NOT NULL,
  metric TEXT NOT NULL,          -- requests | tokens | units
  window TEXT NOT NULL,          -- minute | day | cycle (30-day billing cycle) | month
  window_key TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,      -- settled consumption
  reserved INTEGER NOT NULL DEFAULT 0,  -- in-flight reservations not yet settled
  cap INTEGER,                          -- NULL means track only, never block
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider, metric, window, window_key)
);
CREATE INDEX IF NOT EXISTS idx_quota_buckets_window ON quota_buckets(window, window_key);
