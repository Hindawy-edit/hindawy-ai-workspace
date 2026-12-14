-- 0017 — re-enable the independent review roles after qualifying their models.
--
-- Both agents are bound to free OpenRouter endpoints that this deployment already uses in
-- production: `nvidia/nemotron-3-ultra-550b-a55b:free` (the planner) and `gemini-3.5-flash-lite`
-- (the synthesizer and researchers). Both were exercised with real Arabic briefs through the app on
-- 2026-12-07 and returned usable verdicts; the qualification record is
-- docs/MODEL_ARABIC_QUALIFICATION.md.
--
-- They were disabled while a skipped review was being reported as a pass. That defect is fixed, so a
-- disabled reviewer now says so in the answer instead of pretending to have reviewed, and an enabled
-- one is a real independent check.
UPDATE agents
SET enabled = 1,
    lifecycle_status = 'active',
    last_health_status = 'unverified',
    updated_at = '2026-12-07T08:40:00.000Z'
WHERE slug IN ('reviewer', 'quality_evaluator');

-- The OCR agent's display name still said GLM-4.6V-Flash after it was rebound to another model.
-- A label that names a model the agent is not running is a false claim in the interface.
UPDATE agents
SET name = 'Nemotron 3.5 Super VL — Vision & OCR Reviewer',
    description = 'Independent vision and OCR reviewer: reads the transmitted images and reports the text and structure they contain, with Arabic support.',
    updated_at = '2026-12-07T08:40:00.000Z'
WHERE slug = 'glm_vision_ocr';
