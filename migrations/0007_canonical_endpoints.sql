-- 0007: canonical model identity vs provider endpoint (second change order, sections 5, 7, 9).
--
-- Additive. model_profiles stays exactly as it is and keeps serving the existing pages and
-- the legacy free-only guard; this migration adds the two-level registry the change order
-- asks for, plus an account-level consent setting.
--
-- Billing status vocabulary (change order section 3):
--   free_active | free_trial | free_quota_exhausted | paid_locked | unverified | deprecated
--
-- Nothing is marked free here on the strength of a catalogue listing or a name. Every seeded
-- endpoint is 'unverified' and disabled unless a real call proved otherwise; the one endpoint
-- that a live app-level test passed today is marked free_active with its verification time.

CREATE TABLE IF NOT EXISTS canonical_models (
  canonical_model_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  publisher TEXT NOT NULL DEFAULT '',
  model_family TEXT NOT NULL DEFAULT '',
  role_tags TEXT NOT NULL DEFAULT '[]',
  preferred_agent_role TEXT NOT NULL DEFAULT '',
  input_modalities TEXT NOT NULL DEFAULT '["text"]',
  output_modalities TEXT NOT NULL DEFAULT '["text"]',
  context_window INTEGER NOT NULL DEFAULT 0,
  license_or_terms_url TEXT NOT NULL DEFAULT '',
  capability_notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_endpoints (
  endpoint_id TEXT PRIMARY KEY,
  canonical_model_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_model_id TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL DEFAULT 'openai-compatible',
  credential_secret_ref TEXT NOT NULL DEFAULT '',
  billing_status TEXT NOT NULL DEFAULT 'unverified',
  cost_in_per_m REAL NOT NULL DEFAULT 0,
  cost_out_per_m REAL NOT NULL DEFAULT 0,
  free_quota_type TEXT NOT NULL DEFAULT '',
  free_quota_limit INTEGER,
  free_quota_remaining INTEGER,
  reset_at TEXT,
  rate_limits TEXT NOT NULL DEFAULT '{}',
  expiry_at TEXT,
  input_modalities TEXT NOT NULL DEFAULT '["text"]',
  output_modalities TEXT NOT NULL DEFAULT '["text"]',
  context_limit INTEGER NOT NULL DEFAULT 0,
  max_output_tokens INTEGER NOT NULL DEFAULT 0,
  supports_images INTEGER NOT NULL DEFAULT 0,
  supports_video INTEGER NOT NULL DEFAULT 0,
  supports_audio INTEGER NOT NULL DEFAULT 0,
  supports_tools INTEGER NOT NULL DEFAULT 0,
  supports_parallel_tool_calls INTEGER NOT NULL DEFAULT 0,
  supports_json_mode INTEGER NOT NULL DEFAULT 0,
  supports_json_schema INTEGER NOT NULL DEFAULT 0,
  supports_streaming INTEGER NOT NULL DEFAULT 0,
  video_duration_limit_seconds INTEGER,
  video_sampling_constraints TEXT NOT NULL DEFAULT '',
  audio_duration_limit_seconds INTEGER,
  data_use_policy TEXT NOT NULL DEFAULT 'unknown',
  retention_policy TEXT NOT NULL DEFAULT 'unknown',
  policy_source_url TEXT NOT NULL DEFAULT '',
  verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'unverified',
  enabled INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 100,
  health_status TEXT NOT NULL DEFAULT 'unknown',
  last_success_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (provider_id, provider_model_id)
);

CREATE TABLE IF NOT EXISTS workspace_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE agents ADD COLUMN canonical_model_id TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_endpoints_canonical ON model_endpoints (canonical_model_id, priority);
CREATE INDEX IF NOT EXISTS idx_endpoints_route ON model_endpoints (enabled, billing_status, provider_id);

-- Provider rows for the two accounts the owner approved creating.
INSERT OR IGNORE INTO providers (id, name, kind, base_url, status, free_tier_note, created_at) VALUES
 ('baidu_qianfan', 'Baidu Qianfan', 'openai-compatible', 'https://qianfan.baidubce.com/v2', 'unconfigured',
  'Paid route. No free entitlement established for this account, so it is recorded as paid-locked.', '2026-12-06T00:00:00.000Z'),
 ('google_cloud', 'Google Cloud Agent Platform', 'google', 'https://us-central1-aiplatform.googleapis.com', 'unconfigured',
  'Pay-as-you-go. No separate free quota established, so it is recorded as paid-locked.', '2026-12-06T00:00:00.000Z'),
 ('particle', 'Particle', 'openai-compatible', '', 'unconfigured',
  'Direct endpoint assumed paid unless the account shows a no-cost entitlement.', '2026-12-06T00:00:00.000Z');

-- Canonical models: one row per model identity, shared by every provider that serves it.
INSERT OR IGNORE INTO canonical_models (canonical_model_id, display_name, publisher, model_family, role_tags, preferred_agent_role, input_modalities, output_modalities, context_window, license_or_terms_url, capability_notes, created_at) VALUES
 ('cm_nemotron_ultra', 'Nemotron 3 Ultra 550B-A55B', 'NVIDIA', 'Nemotron 3', '["planner","synthesizer","reasoning"]', 'chief_architect',
  '["text"]', '["text"]', 131072, 'https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b',
  'Text-only chief architect: decomposition, architecture, cross-agent synthesis.', '2026-12-06T00:00:00.000Z'),
 ('cm_gemini_hydrogen', 'Gemini 4 Hydrogen', 'Google', 'Gemini 4', '["video","multimodal","reasoning"]', 'multimodal_analyst',
  '["text","image","audio","video","pdf"]', '["text"]', 1048576, 'https://ai.google.dev/gemini-api/docs/pricing',
  'Full-video and long multimodal reasoning. Free tier may use inputs to improve Google products. Search grounding is not part of the free tier and is never invoked.', '2026-12-06T00:00:00.000Z'),
 ('cm_super_vl', 'Nemotron 3.5 Super VL 120B', 'NVIDIA', 'Nemotron 3.5', '["visual","video"]', 'visual_analyst',
  '["text","image","video"]', '["text"]', 131072, 'https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b',
  'Primary visual and keyframe analyst.', '2026-12-06T00:00:00.000Z'),
 ('cm_particle1', 'Particle-1', 'Particle', 'Particle', '["coding","agentic"]', 'coding_engineer',
  '["text"]', '["text"]', 131072, 'https://openrouter.ai/particle-ai/particle-1:free',
  'Coding and repository work. Only the verified free variant may run.', '2026-12-06T00:00:00.000Z'),
 ('cm_ernie55', 'ERNIE 5.5 Flash Preview', 'Baidu', 'ERNIE 5.5', '["research","long-context"]', 'research_analyst',
  '["text"]', '["text"]', 131072, 'https://openrouter.ai/baidu/ernie-5.5-flash-preview:free',
  'Research synthesis and long-context text.', '2026-12-06T00:00:00.000Z'),
 ('cm_nano_omni', 'Nemotron 3 Nano Omni 30B-A3B', 'NVIDIA', 'Nemotron 3', '["video","audio","motion"]', 'motion_analyst',
  '["text","image","video","audio"]', '["text"]', 131072, 'https://build.nvidia.com/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'Temporal video and audio perception. Documented English-only and short-video limits; the endpoint record carries them.', '2026-12-06T00:00:00.000Z'),
 ('cm_gemma4_31b', 'Gemma 4 31B IT', 'Google', 'Gemma 4', '["review","multilingual"]', 'qa_reviewer',
  '["text","image"]', '["text"]', 131072, 'https://build.nvidia.com/google/gemma-4-31b-it',
  'Arabic and English copy QA and independent review. Not the same model as Gemma 4 26B and never substituted for it.', '2026-12-06T00:00:00.000Z'),
 ('cm_nemotron_lightning', 'Nemotron 3.5 Lightning 30B-A3B', 'NVIDIA', 'Nemotron 3.5', '["classifier","fast"]', 'router',
  '["text"]', '["text"]', 131072, 'https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b',
  'Fast classification and lightweight extraction. Structured output is validated in application code.', '2026-12-06T00:00:00.000Z'),
 ('cm_pplx_decider', 'Perplexity Decider V1.3', 'Perplexity', 'Decider', '["decision","scoring"]', 'quality_scorer',
  '["text"]', '["text"]', 32768, 'https://openrouter.ai/perplexity/pplx-decider-v1.3:free',
  'Rubric scoring through a decisions contract, not a chat completion. Never used as a writer or reviewer.', '2026-12-06T00:00:00.000Z'),
 ('cm_gemini_flash_lite', 'Gemini 3.5 Flash Lite', 'Google', 'Gemini 3.5', '["worker","classifier","summariser"]', 'fast_worker',
  '["text","image","audio","video","pdf"]', '["text"]', 1048576, 'https://ai.google.dev/gemini-api/docs/pricing',
  'Verified free-tier worker on this account. Free tier may use inputs to improve Google products.', '2026-12-06T00:00:00.000Z'),
 ('cm_gemini_flash_preview', 'Gemini 3 Flash (preview)', 'Google', 'Gemini 3', '["worker","analyst"]', 'worker',
  '["text","image","audio","video","pdf"]', '["text"]', 1048576, 'https://ai.google.dev/gemini-api/docs/pricing',
  'Registered free-tier candidate, not yet smoke tested.', '2026-12-06T00:00:00.000Z'),
 ('cm_gpt_oss_120b', 'GPT-OSS 120B', 'OpenAI', 'GPT-OSS', '["critic","worker"]', 'critic',
  '["text"]', '["text"]', 131072, 'https://console.groq.com/docs/models',
  'Independent text critic and compact synthesis.', '2026-12-06T00:00:00.000Z'),
 ('cm_gpt_oss_20b', 'GPT-OSS 20B', 'OpenAI', 'GPT-OSS', '["worker"]', 'worker',
  '["text"]', '["text"]', 131072, 'https://console.groq.com/docs/models',
  'Lighter text worker. Not equivalent to the 120B model.', '2026-12-06T00:00:00.000Z'),
 ('cm_qwen38', 'Qwen 3.8 27B', 'Alibaba', 'Qwen 3.8', '["vision","coding"]', 'visual_critic',
  '["text","image"]', '["text"]', 131072, 'https://console.groq.com/docs/vision',
  'Vision-capable general analyst where the endpoint accepts images.', '2026-12-06T00:00:00.000Z'),
 ('cm_glm47', 'GLM 4.7 Flash', 'Z.ai', 'GLM', '["worker"]', 'worker',
  '["text"]', '["text"]', 0, 'https://developers.cloudflare.com/workers-ai/models/',
  'Lightweight Workers AI text worker.', '2026-12-06T00:00:00.000Z'),
 ('cm_gemma4_26b', 'Gemma 4 26B A4B', 'Google', 'Gemma 4', '["visual","review"]', 'visual_critic',
  '["text","image"]', '["text"]', 131072, 'https://developers.cloudflare.com/workers-ai/models/',
  'Independent multimodal reviewer. Distinct from Gemma 4 31B.', '2026-12-06T00:00:00.000Z'),
 ('cm_nemotron_cf_120b', 'Nemotron 3 120B A12B (Workers AI)', 'NVIDIA', 'Nemotron 3', '["planner","worker"]', 'worker',
  '["text"]', '["text"]', 0, 'https://developers.cloudflare.com/workers-ai/models/',
  'Workers AI text route on the free plan.', '2026-12-06T00:00:00.000Z'),
 ('cm_nemotron_embed', 'Nemotron 3.5 Embed 1B', 'NVIDIA', 'Nemotron 3.5', '["embeddings"]', 'reference_retriever',
  '["text","image"]', '["text"]', 8192, 'https://openrouter.ai/nvidia',
  'Embedding model. Never called as a chat generator.', '2026-12-06T00:00:00.000Z'),
 ('cm_nemotron_rerank', 'Nemotron 3.5 Rerank 8B', 'NVIDIA', 'Nemotron 3.5', '["reranking"]', 'reference_reranker',
  '["text","image"]', '["text"]', 8192, 'https://openrouter.ai/nvidia',
  'Reranking model. Never called as a chat generator.', '2026-12-06T00:00:00.000Z');

-- Provider endpoints. Every row starts unverified and disabled; a live test promotes it.
INSERT OR IGNORE INTO model_endpoints (endpoint_id, canonical_model_id, provider_id, provider_model_id, protocol, credential_secret_ref, billing_status, input_modalities, output_modalities, context_limit, supports_images, supports_video, supports_audio, supports_tools, supports_json_mode, supports_streaming, data_use_policy, retention_policy, policy_source_url, status, enabled, priority, created_at, updated_at) VALUES
 ('ep_nim_ultra', 'cm_nemotron_ultra', 'nvidia_nim_trial', 'nvidia/nemotron-3-ultra-550b-a55b', 'openai-compatible', 'NVIDIA_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'trial', 'trial', 'https://docs.api.nvidia.com/nim/docs/product', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_ultra', 'cm_nemotron_ultra', 'openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_ultra_paid', 'cm_nemotron_ultra', 'openrouter', 'nvidia/nemotron-3-ultra-550b-a55b', 'openai-compatible', 'OPENROUTER_API_KEY', 'paid_locked', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'paid_locked', 0, 900, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_gemini_hydrogen', 'cm_gemini_hydrogen', 'gemini', 'gemini-4-hydrogen', 'google-generate-content', 'GEMINI_API_KEY', 'unverified', '["text","image","audio","video","pdf"]', '["text"]', 1048576, 1,1,1, 1, 1, 1, 'yes', 'free_tier_logging', 'https://ai.google.dev/gemini-api/docs/pricing', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_gcp_hydrogen', 'cm_gemini_hydrogen', 'google_cloud', 'gemini-4-hydrogen', 'google-generate-content', '', 'paid_locked', '["text","image","audio","video","pdf"]', '["text"]', 1048576, 1,1,1, 1, 1, 1, 'no', 'unknown', 'https://cloud.google.com/vertex-ai/pricing', 'paid_locked', 0, 900, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_nim_supervl', 'cm_super_vl', 'nvidia_nim_trial', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'openai-compatible', 'NVIDIA_API_KEY', 'unverified', '["text","image","video"]', '["text"]', 131072, 1,1,0, 0, 1, 1, 'trial', 'trial', 'https://docs.api.nvidia.com/nim/docs/product', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_supervl', 'cm_super_vl', 'openrouter', 'nvidia/nemotron-3.5-super-vl:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text","image","video"]', '["text"]', 131072, 1,1,0, 0, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_particle1', 'cm_particle1', 'openrouter', 'particle-ai/particle-1:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_particle_direct', 'cm_particle1', 'particle', 'particle-1', 'openai-compatible', '', 'paid_locked', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', '', 'paid_locked', 0, 900, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_ernie', 'cm_ernie55', 'openrouter', 'baidu/ernie-5.5-flash-preview:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 0, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_qianfan_ernie', 'cm_ernie55', 'baidu_qianfan', 'ernie-5.5-flash-preview', 'openai-compatible', '', 'paid_locked', '["text"]', '["text"]', 131072, 0,0,0, 0, 1, 1, 'unknown', 'unknown', '', 'paid_locked', 0, 900, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_nim_nano_omni', 'cm_nano_omni', 'nvidia_nim_trial', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'openai-compatible', 'NVIDIA_API_KEY', 'unverified', '["text","image","video","audio"]', '["text"]', 131072, 1,1,1, 0, 1, 1, 'trial', 'trial', 'https://docs.api.nvidia.com/nim/docs/product', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_nano_omni', 'cm_nano_omni', 'openrouter', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text","image","video","audio"]', '["text"]', 131072, 1,1,1, 0, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_nim_gemma31', 'cm_gemma4_31b', 'nvidia_nim_trial', 'google/gemma-4-31b-it', 'openai-compatible', 'NVIDIA_API_KEY', 'unverified', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 1, 1, 'trial', 'trial', 'https://build.nvidia.com/google/gemma-4-31b-it', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_gemma31', 'cm_gemma4_31b', 'openrouter', 'google/gemma-4-31b-it:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_nim_lightning', 'cm_nemotron_lightning', 'nvidia_nim_trial', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'openai-compatible', 'NVIDIA_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'trial', 'trial', 'https://docs.api.nvidia.com/nim/docs/product', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_lightning', 'cm_nemotron_lightning', 'openrouter', 'nvidia/nemotron-3.5-lightning:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_decider', 'cm_pplx_decider', 'openrouter', 'perplexity/pplx-decider-v1.3:free', 'openrouter-decisions', 'OPENROUTER_API_KEY', 'unverified', '["text"]', '["text"]', 32768, 0,0,0, 0, 1, 0, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_decider_flash', 'cm_pplx_decider', 'openrouter', 'perplexity/pplx-decider-flash-v1.3:free', 'openrouter-decisions', 'OPENROUTER_API_KEY', 'unverified', '["text"]', '["text"]', 32768, 0,0,0, 0, 1, 0, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_gemini_flash_lite', 'cm_gemini_flash_lite', 'gemini', 'gemini-3.5-flash-lite', 'google-generate-content', 'GEMINI_API_KEY', 'free_active', '["text","image","audio","video","pdf"]', '["text"]', 1048576, 1,1,1, 1, 1, 1, 'yes', 'free_tier_logging', 'https://ai.google.dev/gemini-api/docs/pricing', 'free_active', 1, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T18:45:47.000Z'),
 ('ep_gemini_flash_preview', 'cm_gemini_flash_preview', 'gemini', 'gemini-3-flash-preview', 'google-generate-content', 'GEMINI_API_KEY', 'unverified', '["text","image","audio","video","pdf"]', '["text"]', 1048576, 1,1,1, 1, 1, 1, 'yes', 'free_tier_logging', 'https://ai.google.dev/gemini-api/docs/pricing', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_groq_oss120', 'cm_gpt_oss_120b', 'groq', 'openai/gpt-oss-120b', 'openai-compatible', 'GROQ_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', 'https://console.groq.com/docs/rate-limits', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_cf_oss120', 'cm_gpt_oss_120b', 'cloudflare', '@cf/openai/gpt-oss-120b', 'openai-compatible', 'CLOUDFLARE_API_TOKEN', 'paid_locked', '["text"]', '["text"]', 131072, 0,0,0, 0, 1, 1, 'no', 'no', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 'paid_locked', 0, 900, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_groq_oss20', 'cm_gpt_oss_20b', 'groq', 'openai/gpt-oss-20b', 'openai-compatible', 'GROQ_API_KEY', 'unverified', '["text"]', '["text"]', 131072, 0,0,0, 1, 1, 1, 'unknown', 'unknown', 'https://console.groq.com/docs/rate-limits', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_groq_qwen38', 'cm_qwen38', 'groq', 'qwen/qwen3.8-27b', 'openai-compatible', 'GROQ_API_KEY', 'unverified', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 1, 1, 'unknown', 'unknown', 'https://console.groq.com/docs/vision', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_cf_qwen38', 'cm_qwen38', 'cloudflare', '@cf/qwen/qwen3.8-27b', 'openai-compatible', 'CLOUDFLARE_API_TOKEN', 'unverified', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 1, 1, 'no', 'no', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_cf_glm47', 'cm_glm47', 'cloudflare', '@cf/zai-org/glm-4.7-flash', 'openai-compatible', 'CLOUDFLARE_API_TOKEN', 'unverified', '["text"]', '["text"]', 0, 0,0,0, 0, 1, 1, 'no', 'no', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_cf_gemma26', 'cm_gemma4_26b', 'cloudflare', '@cf/google/gemma-4-26b-a4b-it', 'openai-compatible', 'CLOUDFLARE_API_TOKEN', 'unverified', '["text"]', '["text"]', 0, 0,0,0, 0, 1, 1, 'no', 'no', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 'unverified', 0, 20, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_gemma26', 'cm_gemma4_26b', 'openrouter', 'google/gemma-4-26b-a4b-it:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_cf_nemotron120', 'cm_nemotron_cf_120b', 'cloudflare', '@cf/nvidia/nemotron-3-120b-a12b', 'openai-compatible', 'CLOUDFLARE_API_TOKEN', 'unverified', '["text"]', '["text"]', 0, 0,0,0, 0, 1, 1, 'no', 'no', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 'unverified', 0, 10, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_embed', 'cm_nemotron_embed', 'openrouter', 'nvidia/nemotron-3.5-embed-1b:free', 'openai-embeddings', 'OPENROUTER_API_KEY', 'unverified', '["text","image"]', '["text"]', 8192, 0,0,0, 0, 0, 0, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 50, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z'),
 ('ep_or_rerank', 'cm_nemotron_rerank', 'openrouter', 'nvidia/nemotron-3.5-rerank-8b:free', 'openai-rerank', 'OPENROUTER_API_KEY', 'unverified', '["text","image"]', '["text"]', 8192, 0,0,0, 0, 0, 0, 'unknown', 'unknown', 'https://openrouter.ai/docs', 'unverified', 0, 50, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z');

-- Map the seeded agents to their canonical model. Existing routing fields are untouched.
UPDATE agents SET canonical_model_id = COALESCE((SELECT canonical_model_id FROM model_endpoints e WHERE e.provider_id = agents.provider AND e.provider_model_id = agents.model_id LIMIT 1), '') WHERE canonical_model_id = '';

-- Provider data-processing consent. Recorded as granted by the owner's own change order,
-- which is not the same as a confirmed message in the conversation, so the status says so.
-- The owner confirmed this himself in conversation on 2026-12-06 at 20:46 EET, after being
-- told exactly what it covers: ordinary project data may be sent to third-party model providers
-- whose free-tier terms may log prompts, retain inputs, or use them to improve their products.
-- It does not cover authentication secrets, which never enter prompt content.
INSERT OR IGNORE INTO workspace_settings (key, value, updated_at) VALUES
 ('provider_data_consent', 'granted_by_user', '2026-12-06T20:46:00.000Z'),
 ('provider_data_consent_note', 'Granted by the owner in conversation on 2026-12-06 20:46 EET: ordinary project data may go to free-tier providers whose terms allow logging, retention or product-improvement use. Secrets, keys, tokens, passwords and payment data are never sent as prompt content.', '2026-12-06T20:46:00.000Z');
