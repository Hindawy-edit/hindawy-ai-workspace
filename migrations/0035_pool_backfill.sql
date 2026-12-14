-- Phase 4.1: pools that were created today started at zero while the account already had usage,
-- which made the FreeModel pool report 9% used when it was really 91% spent. Backfill every pool
-- whose window is current from provider_attempts, the attempt-level record, so the remaining figure
-- is the true one. Runs once.
INSERT INTO quota_buckets (provider, metric, window, window_key, used, reserved, cap, updated_at)
SELECT 'freemodel', 'tokens', 'cycle', 'cycle-2026-11-27',
       COALESCE(SUM(tokens_prompt + tokens_completion), 0), 0, 722500, datetime('now')
  FROM provider_attempts
 WHERE provider = 'freemodel' AND created_at >= '2026-11-27T00:00:00.000Z' AND created_at < '2026-12-27T00:00:00.000Z'
ON CONFLICT(provider, metric, window, window_key) DO UPDATE SET used = excluded.used, updated_at = excluded.updated_at;

INSERT INTO quota_buckets (provider, metric, window, window_key, used, reserved, cap, updated_at)
SELECT provider, 'requests', 'day', '2026-12-07', COUNT(*), 0,
       CASE provider WHEN 'gemini' THEN NULL WHEN 'openrouter' THEN 35 ELSE NULL END, datetime('now')
  FROM provider_attempts
 WHERE provider IN ('gemini', 'openrouter') AND created_at >= '2026-12-07T00:00:00.000Z' AND created_at < '2026-12-08T00:00:00.000Z'
 GROUP BY provider
ON CONFLICT(provider, metric, window, window_key) DO UPDATE SET used = excluded.used, updated_at = excluded.updated_at;
