-- Gemini 3.5 Flash answered the owner's real image on the free tier (HTTP 200, correct Arabic
-- description, 4.9 s), so it becomes the intended vision primary with Flash Lite as the backup and
-- nemotron third. Both Gemini endpoints are independent of OpenRouter, so an OpenRouter daily cap no
-- longer removes image analysis.
INSERT OR IGNORE INTO canonical_models
  (canonical_model_id, display_name, publisher, model_family, role_tags, preferred_agent_role,
   input_modalities, output_modalities, context_window, capability_notes, created_at, lifecycle_status)
VALUES
  ('cm_gemini_flash35', 'Gemini 3.5 Flash', 'Google', 'gemini', '["visual","research","review","synthesis","classification"]', 'visual',
   '["text","image","audio","video","pdf"]', '["text"]', 1000000,
   'Vision primary. Answered a real poster image on the Gemini free tier with a correct Arabic description in 4.9 s. Qualified by scripts/vision-qualify.mjs.',
   '2026-12-07T09:54:00.000Z', 'ACTIVE_VERIFIED');

INSERT OR IGNORE INTO model_endpoints
  (endpoint_id, canonical_model_id, provider_id, provider_model_id, protocol, credential_secret_ref,
   billing_status, cost_in_per_m, cost_out_per_m, free_quota_type, input_modalities, output_modalities,
   max_image_count, status, enabled, priority, health_status, created_at, updated_at)
VALUES
  ('ep_gemini_flash35', 'cm_gemini_flash35', 'gemini', 'gemini-3.5-flash', 'gemini',
   'GEMINI_API_KEY', 'free_active', 0, 0, 'free_tier',
   '["text","image","audio","video","pdf"]', '["text"]', 8, 'free_active', 1, 1, 'healthy',
   '2026-12-07T09:54:00.000Z', '2026-12-07T09:54:00.000Z');

-- Vision chain: Flash primary, Flash Lite backup, nemotron (OpenRouter) third.
UPDATE role_routes
   SET chain = '["cm_gemini_flash35","cm_gemini_flash_lite","cm_super_vl"]',
       note = 'Image input only. Gemini 3.5 Flash primary and Flash Lite backup (both independent of OpenRouter), nemotron third for when OpenRouter capacity allows. Text-only models are deliberately absent.',
       updated_at = '2026-12-07T09:54:00.000Z'
 WHERE role_key = 'visual';
