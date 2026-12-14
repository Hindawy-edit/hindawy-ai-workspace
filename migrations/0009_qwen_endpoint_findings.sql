-- 0009: what the live probes on 2026-12-06 actually found for Qwen3.8-27B.
--
-- Tested against the deployed host with the owner's own credentials:
--   * openrouter qwen/qwen3.8-27b:free -> HTTP 404, "This model is unavailable for free.
--     The paid version is available". The free variant does not exist for this account, so the
--     endpoint is recorded as unavailable instead of being left looking testable.
--   * cloudflare @cf/qwen/qwen3.8-27b -> HTTP 200, "ok" in 834 ms. Verified, and free only inside
--     the account's shared daily Neuron allowance, so it is free_shared_quota and enabled.
--   * groq qwen/qwen3.8-27b stays paid_locked: published prices are non-zero.

UPDATE model_endpoints SET
  billing_status = 'unavailable',
  status = 'unavailable',
  enabled = 0,
  health_status = 'failed',
  last_error = 'OpenRouter 404: This model is unavailable for free. The paid version is available.',
  updated_at = '2026-12-06T22:23:00.000Z'
WHERE endpoint_id = 'ep_or_qwen38';

UPDATE model_endpoints SET
  billing_status = 'free_shared_quota',
  status = 'free_shared_quota',
  enabled = 1,
  health_status = 'healthy',
  verified_at = COALESCE(verified_at, '2026-12-06T22:23:00.000Z'),
  last_success_at = COALESCE(last_success_at, '2026-12-06T22:23:00.000Z'),
  free_quota_type = 'shared_daily_neurons',
  updated_at = '2026-12-06T22:23:00.000Z'
WHERE endpoint_id = 'ep_cf_qwen38';
