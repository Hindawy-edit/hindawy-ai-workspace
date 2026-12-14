-- 0005: register the free-tier Gemini models the app can actually reach.
--
-- Live API findings recorded 2026-12-06 against the project's own key
-- (generativelanguage.googleapis.com/v1beta):
--   * gemini-2.0-flash            -> 404, retired for this project
--   * gemini-2.5-flash            -> 404, closed to new users
--   * gemini-flash-latest         -> 429/503 high demand in repeated attempts
--   * gemini-3.5-flash-lite       -> answered a real generateContent call
--   * gemini-3-flash-preview      -> listed for the project, not yet smoke tested
--
-- Both rows are registered as free (zero prompt/completion price) but with
-- status 'unverified' until the app's own POST /api/models/test succeeds.
-- is_free = 1 and zero prices are what the FREE_ONLY guard reads.

INSERT OR IGNORE INTO model_profiles (
  id, provider, model_id, label,
  prompt_price, completion_price, is_free, context_length,
  input_modalities, output_modalities, supported_parameters,
  tool_calling, structured_output, streaming,
  status, last_verified_at, data_policy_note, allowed_roles, synced_at
) VALUES
(
  'mp_gemini_flash_lite', 'gemini', 'gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite',
  0, 0, 1, 1048576,
  '["text","image","audio","video","pdf"]', '["text"]',
  '["temperature","max_output_tokens","response_mime_type","response_schema"]',
  1, 1, 1,
  'unverified', NULL,
  'Free tier: prompts may be used to improve Google products. Do not send confidential client material without explicit approval.',
  '["researcher","summariser","classifier","worker","critic"]',
  '2026-12-06T00:00:00.000Z'
),
(
  'mp_gemini_flash', 'gemini', 'gemini-3-flash-preview', 'Gemini 3 Flash (preview)',
  0, 0, 1, 1048576,
  '["text","image","audio","video","pdf"]', '["text"]',
  '["temperature","max_output_tokens","response_mime_type","response_schema"]',
  1, 1, 1,
  'unverified', NULL,
  'Free tier: prompts may be used to improve Google products. Preview model, behaviour can change.',
  '["researcher","analyst","worker","critic"]',
  '2026-12-06T00:00:00.000Z'
);
