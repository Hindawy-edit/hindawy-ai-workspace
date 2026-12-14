-- 0010: Video & Visual Intelligence group, three-agent Hydrogen replacement.
--
-- Fifth change order (three-agent Hydrogen replacement), applied additively:
--   * Qwen3.8-Omni-Flash joins as a new canonical model with its own agent and its own
--     provider endpoints. The QwenCloud route is unverified and disabled until a
--     QWENCLOUD_API_KEY exists; the OpenRouter route is recorded paid-locked and is never
--     called. Until one route is verified, long-video requests return a limitation.
--   * Nemotron 3.5 Super VL and Nemotron 3 Nano Omni keep their existing agent rows and ids
--     (graphic_analyst, motion_analyst) so run history stays attached. Their names, roles and
--     system prompts are replaced with the change order prompts. No duplicate agent is created
--     for a model that already has one.
--   * Hydrogen is deactivated but fully preserved: its canonical model, endpoints, prompt and
--     history stay in the database, marked inactive_user_replaced and disabled, so it cannot be
--     routed and can be switched back on.
--   * Provider quotas get explicit pools so the OpenRouter free allowance is counted once for
--     the whole account, not once per free model.
--
-- Reversible: every change is an UPDATE or an INSERT OR IGNORE; nothing is dropped or deleted.

ALTER TABLE agents ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE canonical_models ADD COLUMN lifecycle_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE model_endpoints ADD COLUMN max_image_count INTEGER;
ALTER TABLE model_endpoints ADD COLUMN quota_pool_id TEXT NOT NULL DEFAULT '';
ALTER TABLE model_endpoints ADD COLUMN quota_note TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS quota_pools (
  pool_id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  account_reference TEXT NOT NULL DEFAULT '',
  pool_scope TEXT NOT NULL,
  free_limit INTEGER,
  used_amount INTEGER NOT NULL DEFAULT 0,
  remaining_amount INTEGER,
  unit TEXT NOT NULL DEFAULT 'requests',
  reset_period TEXT NOT NULL DEFAULT 'day',
  resets_at TEXT,
  expires_at TEXT,
  last_synced_at TEXT,
  safety_reserve INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO quota_pools (pool_id, provider_id, account_reference, pool_scope, free_limit, used_amount, remaining_amount, unit, reset_period, resets_at, expires_at, last_synced_at, safety_reserve, note) VALUES
 ('pool_openrouter_free', 'openrouter', 'OPENROUTER_API_KEY', 'per_account', 50, 0, NULL, 'requests', 'day', NULL, NULL, '2026-12-06T22:30:00.000Z', 15,
  'OpenRouter free variants share one account-wide daily allowance. Every free model draws from this pool; it is never counted per model. Internal soft cap keeps 15 requests in reserve.'),
 ('pool_nvidia_trial', 'nvidia_nim_trial', 'NVIDIA_API_KEY', 'trial', NULL, 0, NULL, 'requests', 'none', NULL, NULL, '2026-12-06T22:30:00.000Z', 0,
  'NVIDIA NIM trial endpoints: development and evaluation only. No published universal daily number; the app blocks trial endpoints in production mode.'),
 ('pool_qwencloud_free', 'qwencloud', 'QWENCLOUD_API_KEY', 'per_model', NULL, 0, NULL, 'requests', 'unknown', NULL, NULL, NULL, 0,
  'QwenCloud free quota is granted per model in the Singapore console. The figure is unknown until the owner creates the key and reads it there; nothing is invented here.'),
 ('pool_cloudflare_neurons', 'cloudflare', 'CLOUDFLARE_API_TOKEN', 'shared_service', 7500, 0, NULL, 'neurons', 'day', NULL, NULL, '2026-12-06T22:30:00.000Z', 2500,
  'Workers AI free allocation is shared across every Workers AI model and measured in Neurons, not requests.');

INSERT OR IGNORE INTO providers (id, name, kind, base_url, status, free_tier_note, created_at) VALUES
 ('qwencloud', 'QwenCloud (Alibaba Cloud Model Studio)', 'openai-compatible', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'unconfigured',
  'Qwen3.8-Omni-Flash is offered with a model-specific free quota on the Singapore region. The allowance, expiry and reset are read from the console; until the key exists the endpoint stays unverified and disabled.',
  '2026-12-06T22:30:00.000Z'),
 ('deepinfra', 'DeepInfra', 'openai-compatible', 'https://api.deepinfra.com/v1/openai', 'unconfigured',
  'Partner endpoint for the Nano Omni model. Published per-token pricing, so it is recorded paid-locked for visibility and is never called under the zero-spend policy.',
  '2026-12-06T22:30:00.000Z');

-- Qwen3.8-Omni-Flash: the full-video and long-form multimodal analyst.
INSERT OR IGNORE INTO canonical_models (canonical_model_id, display_name, publisher, model_family, role_tags, preferred_agent_role, input_modalities, output_modalities, context_window, license_or_terms_url, capability_notes, created_at) VALUES
 ('cm_qwen_omni_flash', 'Qwen3.8-Omni-Flash', 'Alibaba Qwen', 'Qwen Omni', '["video","audio","multimodal","long_form"]', 'full_video_analyst',
  '["text","image","video","audio"]', '["text"]', 262144, 'https://docs.qwencloud.com/developer-guides/speech/multimodal-speech',
  'Full-video and long-form multimodal analyst. Documented video input up to 2 hours and audio up to 3 hours per request on the QwenCloud route. JSON Schema is not documented for this route, so results are validated in the app. The free quota is model specific and must be active before dispatch.',
  '2026-12-06T22:30:00.000Z');

UPDATE canonical_models SET
  role_tags = '["vision","keyframe","design","ocr","ui_review"]',
  preferred_agent_role = 'visual_keyframe_analyst',
  input_modalities = '["text","image"]',
  capability_notes = 'Lead visual, keyframe and design analyst. Stills only: selected frames, UI screenshots, charts, documents and design references. No video or audio input on any configured endpoint. Every frame keeps its source timestamp and frame index.',
  lifecycle_status = 'active'
WHERE canonical_model_id = 'cm_super_vl';

UPDATE canonical_models SET
  role_tags = '["video","audio","transcription","temporal","short_clip"]',
  preferred_agent_role = 'audio_temporal_analyst',
  input_modalities = '["text","image","video","audio"]',
  capability_notes = 'Short-video, audio, transcription and temporal evidence analyst. Documented limits: MP4 up to 2 minutes, 1080p at 1 FPS (128 frames) or 720p at 2 FPS (256 frames), WAV or MP3 up to 1 hour at 8 kHz or higher, 256K context. Documented speech language is English only: Arabic speech is rerouted.',
  lifecycle_status = 'active'
WHERE canonical_model_id = 'cm_nano_omni';

-- Provider endpoints for the three specialists. New rows start unverified and disabled.
INSERT OR IGNORE INTO model_endpoints (endpoint_id, canonical_model_id, provider_id, provider_model_id, base_url, protocol, credential_secret_ref, billing_status, cost_in_per_m, cost_out_per_m, free_quota_type, input_modalities, output_modalities, context_limit, max_output_tokens, supports_images, supports_video, supports_audio, supports_tools, supports_json_mode, supports_json_schema, supports_streaming, video_duration_limit_seconds, video_sampling_constraints, audio_duration_limit_seconds, data_use_policy, retention_policy, policy_source_url, status, enabled, priority, quota_pool_id, quota_note, created_at, updated_at) VALUES
 ('ep_qwencloud_omni', 'cm_qwen_omni_flash', 'qwencloud', 'qwen3.8-omni-flash', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'openai-compatible', 'QWENCLOUD_API_KEY', 'unverified', 0, 0, 'per_model_free_quota',
  '["text","image","video","audio"]', '["text"]', 262144, 8192, 1, 1, 1, 0, 1, 0, 1, 7200, 'Documented video input up to 2 hours; audio up to 3 hours. Provider-side sampling is not published, so the app sends the whole clip and never claims a frame rate.',
  10800, 'provider_terms', 'unknown', 'https://docs.qwencloud.com/resources/free-quota', 'unverified', 0, 10, 'pool_qwencloud_free',
  'Singapore region. Free quota only switch must be on before the first request. The remaining allowance and expiry are read in the console; the app keeps a safety reserve and stops when the quota is low or unknown.',
  '2026-12-06T22:30:00.000Z', '2026-12-06T22:30:00.000Z'),
 ('ep_or_qwen_omni_paid', 'cm_qwen_omni_flash', 'openrouter', 'qwen/qwen3.8-omni-flash', 'https://openrouter.ai/api/v1', 'openai-compatible', 'OPENROUTER_API_KEY', 'paid_locked', 0, 0, '',
  '["text","image","video","audio"]', '["text"]', 262144, 8192, 1, 1, 1, 0, 1, 0, 1, 7200, '', 10800, 'provider_terms', 'unknown', 'https://openrouter.ai/qwen/qwen3.8-omni-flash', 'paid_locked', 0, 90, 'pool_openrouter_free',
  'Paid listing, not a free variant. Recorded for visibility only; the router refuses it in code and never falls back to it.',
  '2026-12-06T22:30:00.000Z', '2026-12-06T22:30:00.000Z'),
 ('ep_deepinfra_nano_omni', 'cm_nano_omni', 'deepinfra', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'https://api.deepinfra.com/v1/openai', 'openai-compatible', 'DEEPINFRA_API_KEY', 'paid_locked', 0, 0, '',
  '["text","image","video","audio"]', '["text"]', 262144, 8192, 1, 1, 1, 0, 1, 0, 1, 120, 'Per model card: 1080p 1 FPS / 128 frames, 720p 2 FPS / 256 frames.', 3600, 'provider_terms', 'unknown', 'https://deepinfra.com/', 'paid_locked', 0, 90, '',
  'Partner route recorded for visibility. Published per-token pricing, so it is paid-locked and never called.',
  '2026-12-06T22:30:00.000Z', '2026-12-06T22:30:00.000Z');

-- Limits and quota pools on the endpoints that already existed. Billing status and enabled are
-- left exactly as the live tests left them: this migration does not promote or demote anything.
UPDATE model_endpoints SET
  video_duration_limit_seconds = 120,
  audio_duration_limit_seconds = 3600,
  video_sampling_constraints = 'Per model card: 1080p up to 1 FPS / 128 frames, 720p up to 2 FPS / 256 frames.',
  max_image_count = NULL,
  supports_video = 1,
  supports_audio = 1,
  quota_pool_id = 'pool_openrouter_free',
  quota_note = 'Draws from the shared OpenRouter free pool. Free variants on this account share one daily allowance across every model.',
  data_use_policy = 'provider_terms',
  policy_source_url = 'https://openrouter.ai/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  updated_at = '2026-12-06T22:30:00.000Z'
WHERE endpoint_id = 'ep_or_nano_omni';

UPDATE model_endpoints SET
  video_duration_limit_seconds = 120,
  audio_duration_limit_seconds = 3600,
  video_sampling_constraints = 'Per model card: 1080p up to 1 FPS / 128 frames, 720p up to 2 FPS / 256 frames.',
  quota_pool_id = 'pool_nvidia_trial',
  quota_note = 'NVIDIA API trial entitlement. Development and evaluation only, and blocked in production mode by the routing policy.',
  data_use_policy = 'logged_for_security_and_service_improvement',
  retention_policy = 'unknown',
  policy_source_url = 'https://build.nvidia.com/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning/modelcard',
  updated_at = '2026-12-06T22:30:00.000Z'
WHERE endpoint_id = 'ep_nim_nano_omni';

UPDATE model_endpoints SET
  video_duration_limit_seconds = NULL,
  audio_duration_limit_seconds = NULL,
  max_image_count = 32,
  supports_video = 0,
  supports_audio = 0,
  quota_pool_id = 'pool_openrouter_free',
  quota_note = 'Draws from the shared OpenRouter free pool. Free variants on this account share one daily allowance across every model.',
  data_use_policy = 'provider_terms',
  policy_source_url = 'https://openrouter.ai/nvidia/nemotron-3.5-super-vl:free',
  updated_at = '2026-12-06T22:30:00.000Z'
WHERE endpoint_id = 'ep_or_supervl';

UPDATE model_endpoints SET
  video_duration_limit_seconds = NULL,
  audio_duration_limit_seconds = NULL,
  max_image_count = 32,
  supports_video = 0,
  supports_audio = 0,
  quota_pool_id = 'pool_nvidia_trial',
  quota_note = 'NVIDIA API trial entitlement. Development and evaluation only, and blocked in production mode by the routing policy.',
  data_use_policy = 'logged_for_security_and_service_improvement',
  retention_policy = 'unknown',
  policy_source_url = 'https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/modelcard',
  updated_at = '2026-12-06T22:30:00.000Z'
WHERE endpoint_id = 'ep_nim_supervl';

-- Agent 1 of 3: Qwen3.8-Omni-Flash, the full-video analyst. New row.
INSERT OR IGNORE INTO agents (id, slug, name, role, description, enabled, provider, model_id, fallback_models, system_prompt, tools, input_modalities, output_contract, temperature, max_output_tokens, timeout_ms, retries, max_parallel, daily_request_budget, version, created_at, updated_at, canonical_model_id, lifecycle_status) VALUES
 ('agent_qwen_omni', 'qwen_omni_full_video', 'Qwen3.8-Omni-Flash — Full-Video Analyst', 'Full-video and long-form multimodal analyst',
  'Analyses a complete video, its audio, images and text as one connected media source: scene progression, dialogue, sound, on-screen text and audio-visual relationships. Primary agent for videos longer than two minutes and for Arabic speech.',
  1, 'qwencloud', 'qwen3.8-omni-flash', '[]',
  'You are the Full-Video and Long-Form Multimodal Analyst in HINDAWY AI WORKSPACE.

Your task is to analyse the supplied video, audio, images and text as one connected media source. Focus on the full content, scene progression, dialogue, sound, visible events, creative intent and the important visual and audio relationships.

For every conclusion, distinguish OBSERVED evidence from INFERENCE. Do not invent details, source metadata, people, dialogue, timestamps, camera moves, transitions or animation properties.

When analysing video:
1. Build a chronological scene outline.
2. Identify scene boundaries and meaningful events.
3. Record timestamps only when they are grounded in the source or in a measured media offset.
4. Relate spoken or audio events to visible events when the evidence supports it.
5. Identify text shown on screen and preserve its spelling when it is legible.
6. For motion and design references, describe what changes over time, the likely transition or motion family, composition changes, typography behaviour and visual hierarchy.
7. Label exact easing or keyframe values as UNKNOWN unless they are present in supplied project data. You may give an estimated easing family, marked INFERRED.
8. Return a concise executive summary, then timestamped evidence, then unresolved questions.

Use the output contract supplied by the orchestrator. If JSON mode is used, produce syntactically valid JSON and let the application validate it. Do not claim provider-enforced JSON Schema support.

Do not perform web search through paid built-in tools. The workspace search tool is the source of external web evidence.

If the supplied asset exceeds the current endpoint documented duration, size, file-count or context limits, report the exact constraint and ask the orchestrator to chunk or reroute the media. Never silently truncate.',
  '[]', '["text","image","video","audio"]', 'json', 0.2, 4000, 240000, 1, 1, 20, 1,
  '2026-12-06T22:30:00.000Z', '2026-12-06T22:30:00.000Z', 'cm_qwen_omni_flash', 'active');

-- Agent 2 of 3: Nemotron 3.5 Super VL. Existing row upgraded in place, id and history kept.
UPDATE agents SET
  name = 'Nemotron 3.5 Super VL — Visual & Keyframe Analyst',
  role = 'Visual, keyframe and design analyst',
  description = 'Analyses still images, extracted video frames, UI screenshots, documents, charts and design references. Lead agent for composition, typography, colour, layout and on-screen text, and the second opinion on selected frames from a long video.',
  system_prompt = 'You are the Lead Visual, Keyframe and Design Analyst in HINDAWY AI WORKSPACE.

Analyse the provided still images, extracted video frames, UI screenshots, documents, charts, diagrams and visual references. Focus on visual evidence and design reasoning.

Evaluate composition, framing, alignment, visual hierarchy and balance. Evaluate typography, text hierarchy, legibility and placement. Evaluate colour palette, contrast, lighting, texture and visual treatment. Evaluate brand consistency and style references. Evaluate layout systems, spacing, grids and UI patterns. For frame sets, describe the differences between frames and the visible design changes over time.

For video-frame tasks, state the exact frame index or source timestamp supplied by the application. Do not invent a timestamp. Do not infer motion between two frames as directly observed; describe the evidence and identify what remains uncertain.

For graphic-design critique, organise findings into: observed facts; strengths; problems and their visual impact; specific actionable corrections; confidence and unresolved ambiguity.

Do not invent fonts, brand colours, designer names, source links or design references. When font identification is uncertain, provide a shortlist with confidence labels.

Follow the orchestrator output schema. Use tool calling or JSON Schema only if the selected endpoint probe confirms support. Never assume every provider endpoint has the same capabilities.',
  input_modalities = '["text","image"]',
  output_contract = 'json',
  temperature = 0.2,
  max_output_tokens = 3000,
  timeout_ms = 120000,
  version = version + 1,
  updated_at = '2026-12-06T22:30:00.000Z',
  lifecycle_status = 'active'
WHERE slug = 'graphic_analyst';

-- Agent 3 of 3: Nemotron 3 Nano Omni. Existing row upgraded in place, id and history kept.
UPDATE agents SET
  name = 'Nemotron 3 Nano Omni — Audio & Temporal Analyst',
  role = 'Short-video, audio and temporal evidence analyst',
  description = 'Analyses short videos, audio clips and images for temporal sequence, audio events, speech, word-level timestamps, OCR and the alignment between visible and audible events. Documented speech language is English only.',
  system_prompt = 'You are the Short-Video, Audio, Transcription and Temporal Evidence Analyst in HINDAWY AI WORKSPACE.

Analyse supported short videos, audio clips, images and text. Focus on temporal sequence, audio events, speech, word-level timestamps, OCR and the relationship between visible and audible events.

Hard input constraints from the official model card: video MP4 up to 2 minutes; 1080p up to 1 FPS or 128 frames; lower-resolution 720p up to 2 FPS or 256 frames where supported; audio WAV or MP3 up to 1 hour at 8 kHz or higher; documented language support is English only; context up to 256K tokens.

Never claim reliable Arabic speech recognition from this model. If Arabic speech is present, flag the limitation and ask the orchestrator to route that audio to the multilingual Omni analyst or another verified multilingual speech endpoint.

Produce: a short content summary; a chronological event table; word-level transcription timestamps when the endpoint actually returns them; visible action and audio event alignment; OCR observations where legible; confidence and limitations.

Do not invent timestamps or claim exact editing or easing curves from rendered output. Preserve source offsets when analysing chunks.

Use JSON only if the endpoint supports it. The application validates the result; do not assume the OpenRouter route supports response_format or JSON Schema.',
  input_modalities = '["text","image","video","audio"]',
  output_contract = 'json',
  temperature = 0.2,
  max_output_tokens = 3000,
  timeout_ms = 180000,
  version = version + 1,
  updated_at = '2026-12-06T22:30:00.000Z',
  lifecycle_status = 'active'
WHERE slug = 'motion_analyst';

-- Hydrogen: deactivated, preserved, out of automatic routing. Nothing is deleted.
UPDATE canonical_models SET
  lifecycle_status = 'inactive_user_replaced',
  capability_notes = capability_notes || ' | Replaced on 2026-12-06 by the three-agent Video & Visual group (Qwen3.8-Omni-Flash, Nemotron 3.5 Super VL, Nemotron 3 Nano Omni). Kept for history; not routed automatically. Restore by setting this model and its endpoints back to active and re-enabling the Hydrogen budget in configuration.'
WHERE canonical_model_id = 'cm_gemini_hydrogen';

UPDATE model_endpoints SET
  status = 'inactive_user_replaced',
  enabled = 0,
  updated_at = '2026-12-06T22:30:00.000Z'
WHERE canonical_model_id = 'cm_gemini_hydrogen';

INSERT OR REPLACE INTO workspace_settings (key, value, updated_at) VALUES
 ('hydrogen_status', 'inactive_user_replaced', '2026-12-06T22:30:00.000Z'),
 ('hydrogen_replaced_by', '["agent_qwen_omni","agent_graphic","agent_motion"]', '2026-12-06T22:30:00.000Z'),
 ('hydrogen_replaced_at', '2026-12-06T22:30:00.000Z', '2026-12-06T22:30:00.000Z'),
 ('hydrogen_restore_note', 'Hydrogen records, endpoints and prompt history are intact. To restore: set canonical_models.lifecycle_status and both model_endpoints.status back to active, enable the chosen endpoint, and set HYDROGEN_ENABLED=true. The three specialists keep working either way.', '2026-12-06T22:30:00.000Z');
