-- 0020 — enable the four qualified FreeModel primaries and record the role chains.
--
-- Qualification evidence: 20 live Arabic and role probes on 2026-12-07 (5 fixed prompts x 4 ids)
-- all returned HTTP 200 with usable Arabic; GPT-6.2 Astra additionally passed a strict-schema
-- planning retest with agents drawn from a fixed enum. grok-4.7 and glm-5.3-flash stay disabled
-- reserves: neither has been through the same probes yet.

UPDATE model_endpoints
SET enabled = 1,
    status = 'qualified',
    health_status = 'verified',
    verified_at = '2026-12-07T10:48:00.000Z',
    updated_at = '2026-12-07T10:48:00.000Z'
WHERE endpoint_id IN ('ep_fm_gpt62_astra', 'ep_fm_deepseek_v41', 'ep_fm_claude_haiku55', 'ep_fm_gpt6_luna');

UPDATE canonical_models
SET lifecycle_status = 'ACTIVE_VERIFIED'
WHERE canonical_model_id IN ('cm_fm_gpt62_astra', 'cm_fm_deepseek_v41', 'cm_fm_claude_haiku55', 'cm_fm_gpt6_luna');

CREATE TABLE IF NOT EXISTS role_routes (
  role_key TEXT PRIMARY KEY,
  chain TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

INSERT OR REPLACE INTO role_routes (role_key, chain, note, updated_at) VALUES
  ('planner', '["cm_fm_gpt62_astra","cm_fm_deepseek_v41","cm_nemotron_ultra","cm_gemini_flash_lite"]',
   'Chief planning. FreeModel first, then the verified independent providers.', '2026-12-07T10:48:00.000Z'),
  ('coding', '["cm_fm_deepseek_v41","cm_fm_gpt6_luna","cm_particle1","cm_nemotron_lightning","cm_gemini_flash_lite"]',
   'Engineering. Particle-1 only because its endpoint is enabled and verified.', '2026-12-07T10:48:00.000Z'),
  ('research', '["cm_fm_deepseek_v41","cm_fm_gpt6_luna","cm_gemini_flash_lite","cm_nemotron_lightning"]',
   'Research analysis and reading.', '2026-12-07T10:48:00.000Z'),
  ('review', '["cm_fm_claude_haiku55","cm_fm_gpt62_astra","cm_gemini_flash_lite","cm_nemotron_ultra"]',
   'Independent review and contradiction detection.', '2026-12-07T10:48:00.000Z'),
  ('synthesis', '["cm_fm_claude_haiku55","cm_fm_gpt6_luna","cm_gemini_flash_lite","cm_nemotron_ultra"]',
   'Final answer synthesis.', '2026-12-07T10:48:00.000Z'),
  ('classification', '["cm_fm_gpt6_luna","cm_nemotron_lightning","cm_gemini_flash_lite"]',
   'Fast routing and classification.', '2026-12-07T10:48:00.000Z'),
  ('visual', '["cm_super_vl","cm_fm_deepseek_v41","cm_fm_claude_haiku55","cm_fm_gpt62_astra","cm_glm46v"]',
   'Image analysis. Every entry must accept image input; GLM-4.6V only after a current endpoint probe.', '2026-12-07T10:48:00.000Z'),
  ('video', '["cm_nano_omni"]',
   'Video. One endpoint exists and it is the only one that accepts video; no FreeModel model is in this chain.', '2026-12-07T10:48:00.000Z'),
  ('audio', '[]',
   'Audio. No qualified free endpoint accepts audio input; the chain is empty on purpose and the app reports the limitation.', '2026-12-07T10:48:00.000Z');
