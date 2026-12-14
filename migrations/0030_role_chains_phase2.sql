-- Phase 2 role chains. Every model listed is currently live and free in the registry; nothing here
-- adds a paid, trial or unverified route.
--
-- synthesis: gpt-6-luna replaced by gpt-6.2-astra, matching review. Both are FreeModel models and
--   share the same account quota, so that step is a model fallback, not a quota escape.
-- planner: deepseek-v4.1 removed (the repair order keeps DeepSeek out of the chains), and the
--   Gemini fallback now comes before nemotron.
-- research/coding: reordered to the order in the repair order. DeepSeek and gpt-6-luna leave these
--   two chains; particle-1 (OpenRouter, free) is the third candidate because no llama-3.1
--   nemotron-ultra endpoint exists in this registry.
-- visual: gemini-3.5-flash removed. It returned 503 on every qualification attempt, so it is not a
--   qualified vision primary. flash-lite leads, Super VL backs it.
-- video: emptied. There is no video pipeline, so nothing may be routed for it.
UPDATE role_routes SET chain = '["cm_fm_claude_haiku55","cm_fm_gpt62_astra","cm_gemini_flash_lite","cm_nemotron_ultra"]' WHERE role_key = 'synthesis';
UPDATE role_routes SET chain = '["cm_fm_gpt62_astra","cm_gemini_flash_lite","cm_nemotron_ultra"]' WHERE role_key = 'planner';
UPDATE role_routes SET chain = '["cm_fm_gpt6_luna","cm_nemotron_lightning","cm_gemini_flash_lite"]' WHERE role_key = 'classification';
UPDATE role_routes SET chain = '["cm_gemini_flash_lite","cm_nemotron_lightning","cm_particle1"]' WHERE role_key = 'research';
UPDATE role_routes SET chain = '["cm_gemini_flash_lite","cm_nemotron_lightning","cm_particle1"]' WHERE role_key = 'coding';
UPDATE role_routes SET chain = '["cm_gemini_flash_lite","cm_super_vl"]' WHERE role_key = 'visual';
UPDATE role_routes SET chain = '[]' WHERE role_key = 'video';
