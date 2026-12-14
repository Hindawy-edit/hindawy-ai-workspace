-- 0019 — FreeModel provider scaffolding and per-attempt provider history.
--
-- The FreeModel account exists and its catalogue was read live on 2026-12-07 (GET /v1/models
-- returned 200 with the six ids below). The provider is still a reseller gateway: unnamed upstream
-- vendors, a domain registered 2026-10-01, and an anonymous operator. Every endpoint is therefore
-- seeded disabled and unverified. Nothing routes to it until the owner approves it explicitly.

CREATE TABLE IF NOT EXISTS provider_attempts (
  attempt_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  task_id TEXT,
  agent_run_id TEXT NOT NULL,
  agent_id TEXT,
  attempt_number INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  endpoint_id TEXT,
  quota_pool TEXT,
  http_status INTEGER,
  provider_error_code TEXT,
  tokens_prompt INTEGER NOT NULL DEFAULT 0,
  tokens_completion INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  retry_decision TEXT NOT NULL DEFAULT '',
  failover_reason TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_attempts_run ON provider_attempts (run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_provider_attempts_agent_run ON provider_attempts (agent_run_id);

INSERT OR IGNORE INTO providers (id, name, kind, base_url, status, free_tier_note, created_at) VALUES
  ('freemodel', 'FreeModel', 'openai-compatible', 'https://freemodel.in/v1', 'unverified',
   'Reseller gateway. Free plan documented as 1,000,000 tokens per 30-day cycle, 30 requests/minute, 400K tokens/minute, 3 parallel requests, ~128K prompt tokens per request. Live header on 2026-12-07 reported 60 requests/minute. Not affiliated with any model vendor; upstream providers unnamed.',
   '2026-12-07T09:30:00.000Z');

INSERT OR IGNORE INTO canonical_models
  (canonical_model_id, display_name, publisher, model_family, role_tags, preferred_agent_role, input_modalities, output_modalities, context_window, license_or_terms_url, capability_notes, created_at)
VALUES
  ('cm_fm_gpt62_astra', 'GPT-6.2 Astra', 'FreeModel', 'gpt', '["planning","architecture","review","synthesis"]', 'planner', '["text"]', '["text"]', 0, 'https://freemodel.in/terms', 'Listed by the live catalogue on 2026-12-07. No capability test has run.', '2026-12-07T09:30:00.000Z'),
  ('cm_fm_deepseek_v41', 'DeepSeek V4.1 Flash 1017', 'FreeModel', 'deepseek', '["coding","research","reasoning"]', 'researcher', '["text"]', '["text"]', 0, 'https://freemodel.in/terms', 'Listed by the live catalogue on 2026-12-07. No capability test has run.', '2026-12-07T09:30:00.000Z'),
  ('cm_fm_claude_haiku55', 'Claude Haiku 5.5', 'FreeModel', 'claude', '["review","synthesis"]', 'qa', '["text"]', '["text"]', 0, 'https://freemodel.in/terms', 'Listed by the live catalogue on 2026-12-07. No capability test has run.', '2026-12-07T09:30:00.000Z'),
  ('cm_fm_gpt6_luna', 'GPT-6 Luna', 'FreeModel', 'gpt', '["classification","summarisation","fast"]', 'researcher', '["text"]', '["text"]', 0, 'https://freemodel.in/terms', 'Listed by the live catalogue on 2026-12-07. No capability test has run.', '2026-12-07T09:30:00.000Z'),
  ('cm_fm_glm53_flash', 'GLM-5.3 Flash', 'FreeModel', 'glm', '["reserve","text"]', '', '["text"]', '["text"]', 0, 'https://freemodel.in/terms', 'Optional text reserve. Listed by the live catalogue; not one of the four primary models.', '2026-12-07T09:30:00.000Z'),
  ('cm_fm_grok47', 'Grok 4.7', 'FreeModel', 'grok', '["unassigned"]', '', '["text"]', '["text"]', 0, 'https://freemodel.in/terms', 'Returned by the live catalogue but named by no role in the order. Not routed anywhere.', '2026-12-07T09:30:00.000Z');

INSERT OR IGNORE INTO model_endpoints
  (endpoint_id, canonical_model_id, provider_id, provider_model_id, base_url, protocol, credential_secret_ref,
   billing_status, free_quota_type, rate_limits, input_modalities, output_modalities, supports_json_mode,
   data_use_policy, retention_policy, policy_source_url, status, enabled, priority, created_at, updated_at)
VALUES
  ('ep_fm_gpt62_astra', 'cm_fm_gpt62_astra', 'freemodel', 'gpt-6.2-astra', 'https://freemodel.in/v1', 'openai-compatible', 'FREEMODEL_API_KEY', 'free', 'shared_account_pool', '{"requests_per_minute":60,"tokens_per_minute":400000,"concurrency":3}', '["text"]', '["text"]', 1, 'reseller_gateway_no_training_claimed', 'chat_content_not_stored_by_gateway_upstream_policy_applies', 'https://freemodel.in/privacy', 'unverified', 0, 10, '2026-12-07T09:30:00.000Z', '2026-12-07T09:30:00.000Z'),
  ('ep_fm_deepseek_v41', 'cm_fm_deepseek_v41', 'freemodel', 'deepseek-v4.1-flash-1017', 'https://freemodel.in/v1', 'openai-compatible', 'FREEMODEL_API_KEY', 'free', 'shared_account_pool', '{"requests_per_minute":60,"tokens_per_minute":400000,"concurrency":3}', '["text"]', '["text"]', 1, 'reseller_gateway_no_training_claimed', 'chat_content_not_stored_by_gateway_upstream_policy_applies', 'https://freemodel.in/privacy', 'unverified', 0, 20, '2026-12-07T09:30:00.000Z', '2026-12-07T09:30:00.000Z'),
  ('ep_fm_claude_haiku55', 'cm_fm_claude_haiku55', 'freemodel', 'claude-haiku-5.5', 'https://freemodel.in/v1', 'openai-compatible', 'FREEMODEL_API_KEY', 'free', 'shared_account_pool', '{"requests_per_minute":60,"tokens_per_minute":400000,"concurrency":3}', '["text"]', '["text"]', 1, 'reseller_gateway_no_training_claimed', 'chat_content_not_stored_by_gateway_upstream_policy_applies', 'https://freemodel.in/privacy', 'unverified', 0, 30, '2026-12-07T09:30:00.000Z', '2026-12-07T09:30:00.000Z'),
  ('ep_fm_gpt6_luna', 'cm_fm_gpt6_luna', 'freemodel', 'gpt-6-luna', 'https://freemodel.in/v1', 'openai-compatible', 'FREEMODEL_API_KEY', 'free', 'shared_account_pool', '{"requests_per_minute":60,"tokens_per_minute":400000,"concurrency":3}', '["text"]', '["text"]', 1, 'reseller_gateway_no_training_claimed', 'chat_content_not_stored_by_gateway_upstream_policy_applies', 'https://freemodel.in/privacy', 'unverified', 0, 40, '2026-12-07T09:30:00.000Z', '2026-12-07T09:30:00.000Z'),
  ('ep_fm_glm53_flash', 'cm_fm_glm53_flash', 'freemodel', 'glm-5.3-flash', 'https://freemodel.in/v1', 'openai-compatible', 'FREEMODEL_API_KEY', 'free', 'shared_account_pool', '{"requests_per_minute":60,"tokens_per_minute":400000,"concurrency":3}', '["text"]', '["text"]', 1, 'reseller_gateway_no_training_claimed', 'chat_content_not_stored_by_gateway_upstream_policy_applies', 'https://freemodel.in/privacy', 'unverified', 0, 50, '2026-12-07T09:30:00.000Z', '2026-12-07T09:30:00.000Z'),
  ('ep_fm_grok47', 'cm_fm_grok47', 'freemodel', 'grok-4.7', 'https://freemodel.in/v1', 'openai-compatible', 'FREEMODEL_API_KEY', 'free', 'shared_account_pool', '{"requests_per_minute":60,"tokens_per_minute":400000,"concurrency":3}', '["text"]', '["text"]', 1, 'reseller_gateway_no_training_claimed', 'chat_content_not_stored_by_gateway_upstream_policy_applies', 'https://freemodel.in/privacy', 'unverified', 0, 60, '2026-12-07T09:30:00.000Z', '2026-12-07T09:30:00.000Z');

INSERT OR IGNORE INTO quota_pools
  (pool_id, provider_id, account_reference, pool_scope, free_limit, used_amount, remaining_amount, unit, reset_period, resets_at, last_synced_at, safety_reserve, note)
VALUES
  ('pool_freemodel_free', 'freemodel', 'single account, one key', 'account', 1000000, 0, 1000000, 'tokens', '30_day_cycle', NULL, '2026-12-07T09:30:00.000Z', 0,
   'One shared allowance for all FreeModel endpoints. 3 concurrent requests, 30 requests/minute planning limit (live header said 60), 400K tokens/minute. Never treat the four models as separate allowances.');
