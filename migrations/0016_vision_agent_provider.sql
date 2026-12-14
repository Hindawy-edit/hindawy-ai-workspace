-- 0016 — the vision/OCR agent was bound to a provider that does not serve its model.
--
-- `glm_vision_ocr` had provider `zai` with model id `nvidia/nemotron-3.5-super-vl:free`. Z.ai does
-- not serve that model, and this deployment has no ZAI_API_KEY, so the agent could not run at all:
-- the call failed as "credentials missing" before any request left the Worker. The model id is the
-- OpenRouter free endpoint that was verified with a real screenshot call on 2026-12-07, so the
-- binding now matches it. Canonical model stays cm_super_vl; history and past runs are untouched.
UPDATE agents
SET provider = 'openrouter',
    model_id = 'nvidia/nemotron-3.5-super-vl:free',
    last_health_status = 'unverified',
    updated_at = '2026-12-07T08:30:00.000Z'
WHERE slug = 'glm_vision_ocr';

-- The Z.ai endpoint itself stays in the registry for history, but it cannot be marked free-active
-- without evidence: there is no credential on this deployment, so it has never been exercised here.
UPDATE model_endpoints
SET status = 'unverified',
    enabled = 0,
    billing_status = 'unverified',
    last_error = 'No ZAI_API_KEY is configured on this deployment, so this endpoint cannot be verified or used under the zero-spend policy.',
    updated_at = '2026-12-07T08:30:00.000Z'
WHERE endpoint_id = 'ep_zai_glm46v';

-- Seeded endpoints whose provider has an adapter but no credential on this deployment are recorded
-- the same way rather than left looking configured. None of them is enabled, so routing never picks
-- them; the note says why.
UPDATE model_endpoints
SET last_error = 'No credential is configured on this deployment for this provider; the endpoint cannot be exercised.',
    updated_at = '2026-12-07T08:30:00.000Z'
WHERE provider_id IN ('qwencloud', 'deepinfra', 'bigmodel')
  AND enabled = 0
  AND (last_error IS NULL OR last_error = '');
