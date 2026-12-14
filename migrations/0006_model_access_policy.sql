-- 0006: quota-aware multi-provider model policy.
--
-- Additive only. Existing rows keep their behaviour: every new column has a default,
-- and every existing model stays exactly as eligible as it was before this migration
-- (free rows are classified as free_tier/free_variant, which the router accepts).
--
-- Classification vocabulary follows the change order:
--   access_class:      free_tier | free_variant | trial_only | paid | unknown
--   commercial_status: allowed | restricted | not_for_production | needs_review | unknown
-- Unknown pricing or an unknown commercial policy is never treated as free or allowed.

ALTER TABLE model_profiles ADD COLUMN access_class TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE model_profiles ADD COLUMN commercial_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE model_profiles ADD COLUMN privacy_training TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE model_profiles ADD COLUMN consent_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_profiles ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE model_profiles ADD COLUMN fallback_model_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE model_profiles ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
ALTER TABLE model_profiles ADD COLUMN units_per_day INTEGER;
ALTER TABLE model_profiles ADD COLUMN unit_name TEXT NOT NULL DEFAULT '';

-- Existing free Gemini rows: free tier with project-specific limits, inputs may train Google products.
UPDATE model_profiles SET access_class = 'free_tier', commercial_status = 'needs_review',
  privacy_training = 'yes', consent_required = 1,
  source_url = 'https://ai.google.dev/gemini-api/docs/pricing'
WHERE provider = 'gemini' AND is_free = 1;

-- Existing OpenRouter rows: a free variant only when the live catalogue said both prices are zero.
UPDATE model_profiles SET access_class = CASE WHEN is_free = 1 THEN 'free_variant' ELSE 'paid' END,
  commercial_status = 'needs_review', privacy_training = 'unknown',
  source_url = 'https://openrouter.ai/docs'
WHERE provider = 'openrouter';

-- Fixture provider is never a real model.
UPDATE model_profiles SET access_class = 'free_variant', commercial_status = 'allowed', privacy_training = 'no'
WHERE provider = 'mock';

INSERT OR IGNORE INTO providers (id, name, kind, base_url, status, free_tier_note, created_at) VALUES
 ('groq', 'Groq', 'openai-compatible', 'https://api.groq.com/openai/v1', 'unconfigured',
  'Free tier snapshot 2026-12-04: 30 requests/min, 1000 requests/day, 8000 tokens/min, 200000 tokens/day for the listed chat models. Token caps bind before request caps. Commercial-use eligibility for fee-free use is recorded as needs_review.',
  '2026-12-06T00:00:00.000Z'),
 ('cloudflare', 'Cloudflare Workers AI', 'cloudflare', 'https://api.cloudflare.com/client/v4', 'unconfigured',
  'Workers Free plan: 10000 Neurons per day shared across Workers AI models. Neurons are a compute allowance, not a request count. Some models moved to the Workers Paid plan in July 2026.',
  '2026-12-06T00:00:00.000Z'),
 ('nvidia_nim_trial', 'NVIDIA NIM (API trial)', 'openai-compatible', 'https://integrate.api.nvidia.com/v1', 'unconfigured',
  'Trial access only: NVIDIA API Trial Terms allow prototyping, research, development and testing and exclude production. Blocked from production routing by the app. No published universal free limit.',
  '2026-12-06T00:00:00.000Z');

-- Gemini 4 Hydrogen: the strategic supervisor. Registered as free tier with project-specific
-- limits, but left unverified until a real account-level call succeeds; the router will not
-- select it while its access class is unknown.
INSERT OR IGNORE INTO model_profiles (
  id, provider, model_id, label, prompt_price, completion_price, is_free, context_length,
  input_modalities, output_modalities, supported_parameters, tool_calling, structured_output, streaming,
  status, last_verified_at, data_policy_note, allowed_roles, synced_at,
  access_class, commercial_status, privacy_training, consent_required, enabled, source_url
) VALUES (
  'mp_gemini_hydrogen', 'gemini', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', 0, 0, 1, 1048576,
  '["text","image","audio","video","pdf"]', '["text"]',
  '["temperature","max_output_tokens","response_mime_type","response_schema"]', 1, 1, 1,
  'unverified', NULL,
  'Free tier: prompts may be used to improve Google products and may be subject to human review. Never send confidential client material without explicit approval.',
  '["strategic_supervisor"]', '2026-12-06T00:00:00.000Z',
  'unknown', 'needs_review', 'yes', 1, 1, 'https://ai.google.dev/gemini-api/docs/pricing'
);

-- Groq free-tier models. Documented snapshot, not yet smoke tested: status stays unverified.
INSERT OR IGNORE INTO model_profiles (
  id, provider, model_id, label, prompt_price, completion_price, is_free, context_length,
  input_modalities, output_modalities, supported_parameters, tool_calling, structured_output, streaming,
  status, last_verified_at, data_policy_note, allowed_roles, synced_at,
  access_class, commercial_status, privacy_training, consent_required, enabled, source_url
) VALUES
 ('mp_groq_oss120', 'groq', 'openai/gpt-oss-120b', 'GPT-OSS 120B (Groq)', 0, 0, 1, 131072,
  '["text"]', '["text"]', '["temperature","max_tokens","tools","response_format"]', 1, 1, 1,
  'unverified', NULL,
  'Groq free tier. Free-tier retention and commercial-use details must be checked against current Groq terms before stronger claims.',
  '["critic","worker","synthesizer"]', '2026-12-06T00:00:00.000Z',
  'free_tier', 'needs_review', 'unknown', 0, 1, 'https://console.groq.com/docs/rate-limits'),
 ('mp_groq_oss20', 'groq', 'openai/gpt-oss-20b', 'GPT-OSS 20B (Groq)', 0, 0, 1, 131072,
  '["text"]', '["text"]', '["temperature","max_tokens","tools","response_format"]', 1, 1, 1,
  'unverified', NULL,
  'Groq free tier. Free-tier retention and commercial-use details must be checked against current Groq terms.',
  '["worker","classifier"]', '2026-12-06T00:00:00.000Z',
  'free_tier', 'needs_review', 'unknown', 0, 1, 'https://console.groq.com/docs/rate-limits'),
 ('mp_groq_qwen38', 'groq', 'qwen/qwen3.8-27b', 'Qwen 3.8 27B (Groq)', 0, 0, 1, 131072,
  '["text","image"]', '["text"]', '["temperature","max_tokens","response_format"]', 0, 1, 1,
  'unverified', NULL,
  'Groq free tier, image input up to three images per request. Free-tier retention and commercial-use details must be checked against current Groq terms.',
  '["visual_analyst","worker"]', '2026-12-06T00:00:00.000Z',
  'free_tier', 'needs_review', 'unknown', 0, 1, 'https://console.groq.com/docs/vision');

-- Cloudflare Workers AI models that were on the Workers Free plan at the documented snapshot.
INSERT OR IGNORE INTO model_profiles (
  id, provider, model_id, label, prompt_price, completion_price, is_free, context_length,
  input_modalities, output_modalities, supported_parameters, tool_calling, structured_output, streaming,
  status, last_verified_at, data_policy_note, allowed_roles, synced_at,
  access_class, commercial_status, privacy_training, consent_required, enabled, source_url, units_per_day, unit_name
) VALUES
 ('mp_cf_glm47', 'cloudflare', '@cf/zai-org/glm-4.7-flash', 'GLM 4.7 Flash (Workers AI)', 0, 0, 1, 0,
  '["text"]', '["text"]', '["temperature","max_tokens"]', 0, 1, 1,
  'unverified', NULL,
  'Workers AI free allocation is a shared Neuron budget. Cloudflare states it does not use Customer Content processed by Workers AI to train AI models.',
  '["worker","summariser"]', '2026-12-06T00:00:00.000Z',
  'free_tier', 'needs_review', 'no', 0, 1, 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 7500, 'neurons'),
 ('mp_cf_gemma4', 'cloudflare', '@cf/google/gemma-4-26b-a4b-it', 'Gemma 4 26B A4B (Workers AI)', 0, 0, 1, 0,
  '["text"]', '["text"]', '["temperature","max_tokens"]', 0, 1, 1,
  'unverified', NULL,
  'Workers AI free allocation is a shared Neuron budget. Cloudflare states it does not use Customer Content processed by Workers AI to train AI models.',
  '["worker","critic"]', '2026-12-06T00:00:00.000Z',
  'free_tier', 'needs_review', 'no', 0, 1, 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 7500, 'neurons'),
 ('mp_cf_nemotron120', 'cloudflare', '@cf/nvidia/nemotron-3-120b-a12b', 'Nemotron 3 120B A12B (Workers AI)', 0, 0, 1, 0,
  '["text"]', '["text"]', '["temperature","max_tokens"]', 0, 1, 1,
  'unverified', NULL,
  'Workers AI free allocation is a shared Neuron budget. Cloudflare states it does not use Customer Content processed by Workers AI to train AI models.',
  '["planner","worker"]', '2026-12-06T00:00:00.000Z',
  'free_tier', 'needs_review', 'no', 0, 1, 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 7500, 'neurons');

CREATE INDEX IF NOT EXISTS idx_model_profiles_routing ON model_profiles (enabled, is_free, provider);
