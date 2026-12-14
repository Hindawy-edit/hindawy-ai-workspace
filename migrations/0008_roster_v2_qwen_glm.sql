-- 0008: Final Model Team v2 — Gemma 4 31B leaves the active QA slot, Qwen3.8-27B and
-- GLM-4.6V-Flash take its place as two separate specialist agents.
--
-- Additive and reversible:
--   * Gemma's agent row is archived (enabled = 0, archived_at set), never deleted, so its
--     history, messages and run records stay intact and it can be switched back on.
--   * Every new endpoint starts 'unverified' and disabled. A live test on the deployed host is
--     the only thing that can promote one, and a promoted endpoint is enabled in the same step.
--   * No credential is created here. Z.ai and BigModel rows exist so the endpoint can be tested
--     the moment the owner supplies a key; until then the adapter reports credentials missing.

ALTER TABLE agents ADD COLUMN archived_at TEXT NOT NULL DEFAULT '';

-- Archive the single Gemma QA slot. The canonical model and its endpoints stay for history.
UPDATE agents SET enabled = 0, archived_at = '2026-12-06T22:22:00.000Z', updated_at = '2026-12-06T22:22:00.000Z'
WHERE slug = 'reviewer';

-- Qwen 3.8 27B becomes the multilingual and multimodal QA agent; GLM 4.6V Flash is a new model.
UPDATE canonical_models SET
  display_name = 'Qwen3.8-27B',
  role_tags = '["qa","multilingual","multimodal","review"]',
  preferred_agent_role = 'multilingual_qa',
  input_modalities = '["text","image","video"]',
  context_window = 262144,
  capability_notes = 'Arabic/English and multilingual copy review, translation QA, visual-text QA and an independent second opinion. Video input only where the endpoint itself accepts it.',
  license_or_terms_url = 'https://openrouter.ai/qwen/qwen3.8-27b:free'
WHERE canonical_model_id = 'cm_qwen38';

INSERT OR IGNORE INTO canonical_models (canonical_model_id, display_name, publisher, model_family, role_tags, preferred_agent_role, input_modalities, output_modalities, context_window, license_or_terms_url, capability_notes, created_at) VALUES
 ('cm_glm46v', 'GLM-4.6V-Flash', 'Z.ai / Zhipu', 'GLM', '["vision","ocr","ui_review"]', 'vision_ocr_reviewer',
  '["text","image"]', '["text"]', 131072, 'https://docs.z.ai/',
  'Independent vision, OCR and UI reviewer. Still images only: no video or audio unless a provider endpoint documents it. Tools and JSON Schema stay off until an endpoint proves them.',
  '2026-12-06T22:22:00.000Z');

INSERT OR IGNORE INTO providers (id, name, kind, base_url, status, free_tier_note, created_at) VALUES
 ('zai', 'Z.ai (Zhipu)', 'openai-compatible', 'https://api.z.ai/api/paas/v4', 'unconfigured',
  'GLM Flash models are offered free on Z.ai accounts, but the numeric allowance is not published. Quota is stored as unknown and no number is invented. Needs a ZAI_API_KEY the owner creates.',
  '2026-12-06T22:22:00.000Z'),
 ('bigmodel', 'BigModel / Zhipu Open Platform', 'openai-compatible', 'https://open.bigmodel.cn/api/paas/v4', 'unconfigured',
  'Candidate second source for GLM-4.6V-Flash. Unverified: the exact model id, account access and free allowance must be proven with a live image request before this endpoint can be enabled.',
  '2026-12-06T22:22:00.000Z');

-- Qwen endpoints: the free OpenRouter variant, the Workers AI shared-Neuron route, and Groq.
INSERT OR IGNORE INTO model_endpoints (endpoint_id, canonical_model_id, provider_id, provider_model_id, protocol, credential_secret_ref, billing_status, cost_in_per_m, cost_out_per_m, free_quota_type, input_modalities, output_modalities, context_limit, supports_images, supports_video, supports_audio, supports_tools, supports_json_mode, supports_streaming, data_use_policy, retention_policy, policy_source_url, status, enabled, priority, created_at, updated_at) VALUES
 ('ep_or_qwen38', 'cm_qwen38', 'openrouter', 'qwen/qwen3.8-27b:free', 'openai-compatible', 'OPENROUTER_API_KEY', 'unverified', 0, 0, 'shared_account_free', '["text","image","video"]', '["text"]', 262144, 1,1,0, 1, 1, 1, 'unknown', 'unknown', 'https://openrouter.ai/qwen/qwen3.8-27b:free', 'unverified', 0, 10, '2026-12-06T22:22:00.000Z', '2026-12-06T22:22:00.000Z'),
 ('ep_cf_qwen38_v2', 'cm_qwen38', 'cloudflare', '@cf/qwen/qwen3.8-27b', 'openai-compatible', 'CLOUDFLARE_API_TOKEN', 'unverified', 0, 0, 'shared_daily_neurons', '["text","image"]', '["text"]', 262144, 1,0,0, 1, 1, 1, 'no', 'no', 'https://developers.cloudflare.com/workers-ai/platform/pricing/', 'unverified', 0, 20, '2026-12-06T22:22:00.000Z', '2026-12-06T22:22:00.000Z');

-- GLM endpoints: Z.ai first, BigModel second. Both unverified until a key exists and a live
-- image request passes. Tools and JSON Schema are off: the free Flash offers do not document them.
INSERT OR IGNORE INTO model_endpoints (endpoint_id, canonical_model_id, provider_id, provider_model_id, protocol, credential_secret_ref, billing_status, cost_in_per_m, cost_out_per_m, free_quota_type, input_modalities, output_modalities, context_limit, supports_images, supports_video, supports_audio, supports_tools, supports_json_mode, supports_json_schema, supports_streaming, data_use_policy, retention_policy, policy_source_url, status, enabled, priority, created_at, updated_at) VALUES
 ('ep_zai_glm46v', 'cm_glm46v', 'zai', 'glm-4.6v-flash', 'openai-compatible', 'ZAI_API_KEY', 'unverified', 0, 0, 'unknown_allowance', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 0, 0, 1, 'unknown', 'unknown', 'https://docs.z.ai/', 'unverified', 0, 10, '2026-12-06T22:22:00.000Z', '2026-12-06T22:22:00.000Z'),
 ('ep_bigmodel_glm46v', 'cm_glm46v', 'bigmodel', 'glm-4.6v-flash', 'openai-compatible', 'BIGMODEL_API_KEY', 'unverified', 0, 0, 'unknown_allowance', '["text","image"]', '["text"]', 131072, 1,0,0, 0, 0, 0, 1, 'unknown', 'unknown', 'https://open.bigmodel.cn/', 'unverified', 0, 20, '2026-12-06T22:22:00.000Z', '2026-12-06T22:22:00.000Z');

-- The Workers AI and Groq Qwen rows already existed from 0007, so they are corrected in place:
-- the shared daily Neuron pool is recorded explicitly, and Groq is locked at its published prices.
UPDATE model_endpoints SET
  canonical_model_id = 'cm_qwen38',
  free_quota_type = 'shared_daily_neurons',
  context_limit = 262144,
  supports_tools = 1,
  supports_json_mode = 1,
  policy_source_url = 'https://developers.cloudflare.com/workers-ai/platform/pricing/',
  updated_at = '2026-12-06T22:22:00.000Z'
WHERE endpoint_id = 'ep_cf_qwen38';

UPDATE model_endpoints SET
  canonical_model_id = 'cm_qwen38',
  billing_status = 'paid_locked',
  status = 'paid_locked',
  enabled = 0,
  cost_in_per_m = 0.29,
  cost_out_per_m = 0.59,
  context_limit = 131042,
  policy_source_url = 'https://console.groq.com/docs/model/qwen/qwen3.8-27b',
  updated_at = '2026-12-06T22:22:00.000Z'
WHERE endpoint_id = 'ep_groq_qwen38';

-- The two new specialist agents. Separate ids, prompts, budgets and canonical models.
INSERT OR IGNORE INTO agents (id, slug, name, role, description, enabled, provider, model_id, fallback_models, system_prompt, tools, input_modalities, output_contract, temperature, max_output_tokens, timeout_ms, retries, max_parallel, daily_request_budget, version, created_at, updated_at, canonical_model_id) VALUES
 ('agent_qwen_qa', 'qwen_multilingual_qa', 'Qwen3.8-27B — Multilingual & Multimodal QA', 'QA review',
  'Independent language and multimodal quality reviewer for Arabic (including Egyptian), MSA, English and mixed text, plus visual-text checks where the endpoint accepts images.',
  1, 'openrouter', 'qwen/qwen3.8-27b:free', '[]',
  'You are an independent language and multimodal quality reviewer. Review Arabic (including Egyptian Arabic), Modern Standard Arabic, English and mixed Arabic-English text, and inspect images when the request includes them. Preserve intended meaning and brand voice: never over-correct colloquial Egyptian Arabic into formal Arabic unless asked. Separate language errors from stylistic preferences. When reviewing text inside an image, quote the exact visible phrase before suggesting a correction. Distinguish what is directly visible from what you interpret. If OCR is uncertain, say so instead of inventing a word. Give corrected alternatives and explain only material changes. Use only the input capabilities this request actually has: never claim to have reviewed a video when only still images were supplied. Return ONLY a JSON object with: agent, task_type, overall_status (pass|needs_revision|uncertain), summary, language_findings[] {text, issue, suggested_revision, severity, confidence}, visual_text_findings[], meaning_preservation, limitations[], confidence.',
  '[]', '["text","image"]', 'json', 0.2, 1600, 90000, 1, 2, 40, 1, '2026-12-06T22:22:00.000Z', '2026-12-06T22:22:00.000Z', 'cm_qwen38'),
 ('agent_glm_vision', 'glm_vision_ocr', 'GLM-4.6V-Flash — Independent Vision & OCR Reviewer', 'Visual review',
  'Independent vision, OCR and UI reviewer: screenshots, document images, charts, diagrams and embedded text. Not the lead creative director and not a video agent.',
  1, 'zai', 'glm-4.6v-flash', '[]',
  'You are an independent visual and OCR reviewer for screenshots, UI captures, document images, charts and diagrams. Read and transcribe visible text faithfully and mark uncertain characters or words. Report alignment, clipping, overlap, hierarchy, spacing and contrast defects that are actually visible, with component-level evidence for UI screenshots. For document images, keep extracted text separate from interpretation. Never invent hidden text, off-screen UI behaviour or brand rules. Do not claim video or audio analysis: this role works on still images only. Return ONLY a JSON object with: agent, task_type, overall_status (pass|needs_revision|uncertain), summary, extracted_text[] {text, location_hint, confidence}, visual_findings[] {issue, evidence, severity, suggested_fix, confidence}, uncertain_regions[], limitations[], confidence.',
  '[]', '["text","image"]', 'json', 0.2, 1600, 90000, 1, 2, 40, 1, '2026-12-06T22:22:00.000Z', '2026-12-06T22:22:00.000Z', 'cm_glm46v');

-- The planner may assign the new specialists, and the old reviewer slug is gone from the list.
UPDATE agents SET
  system_prompt = replace(system_prompt, 'general_researcher, execution_agent, reviewer, synthesizer', 'general_researcher, execution_agent, qwen_multilingual_qa, glm_vision_ocr, synthesizer'),
  updated_at = '2026-12-06T22:22:00.000Z'
WHERE id = 'agent_planner' AND system_prompt LIKE '%execution_agent, reviewer, synthesizer%';

INSERT OR IGNORE INTO workspace_settings (key, value, updated_at) VALUES
 ('roster_version', 'v2-qwen-glm', '2026-12-06T22:22:00.000Z'),
 ('roster_v2_note', 'Gemma 4 31B left the active QA slot on 2026-12-06 and is archived, not deleted. Qwen3.8-27B (multilingual/multimodal QA) and GLM-4.6V-Flash (vision/OCR/UI review) are separate agents with separate prompts, budgets and canonical models.', '2026-12-06T22:22:00.000Z');
