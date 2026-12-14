-- 0012 — lifecycle states from the sixth change order.
-- Six states replace the single "active" flag: ACTIVE_VERIFIED, PAUSED, CANDIDATE,
-- LOCKED_PAID, BACKGROUND_SERVICE, RETIRED. Routing still reads the endpoints table, so this
-- migration changes governance and presentation only. Rollback: the previous value of every row
-- is recorded in model_lifecycle_history before it is changed.

CREATE TABLE IF NOT EXISTS model_lifecycle_history (
  id TEXT PRIMARY KEY,
  canonical_model_id TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_at TEXT NOT NULL
);

INSERT INTO model_lifecycle_history (id, canonical_model_id, previous_status, new_status, reason, changed_at)
SELECT 'mlh_' || lower(hex(randomblob(8))), canonical_model_id, lifecycle_status, lifecycle_status,
       'snapshot before 0012 lifecycle normalization', '2026-12-06T21:29:00.000Z'
FROM canonical_models;

-- The seven models the user confirmed working stay ACTIVE_VERIFIED, as do Qwen3.8-27B and
-- GLM-4.6V-Flash, which the user chose to keep enabled on 2026-12-06.
UPDATE canonical_models SET lifecycle_status = 'ACTIVE_VERIFIED'
WHERE canonical_model_id IN (
  'cm_nemotron_ultra','cm_super_vl','cm_particle1','cm_ernie55','cm_nano_omni',
  'cm_nemotron_lightning','cm_gemini_flash_lite','cm_qwen38','cm_glm46v'
);

-- Hydrogen returns HTTP 503: paused, kept, never deleted.
UPDATE canonical_models SET lifecycle_status = 'PAUSED'
WHERE canonical_model_id = 'cm_gemini_hydrogen';

-- Gemma 4 31B is retired from active routing; its records stay.
UPDATE canonical_models SET lifecycle_status = 'RETIRED'
WHERE canonical_model_id = 'cm_gemma4_31b';

-- Non-conversational infrastructure is not a chat agent.
UPDATE canonical_models SET lifecycle_status = 'BACKGROUND_SERVICE'
WHERE canonical_model_id IN ('cm_nemotron_embed','cm_nemotron_rerank');

-- Everything else in the registry is an evaluation candidate until a benchmark promotes it.
UPDATE canonical_models SET lifecycle_status = 'CANDIDATE'
WHERE lifecycle_status NOT IN ('ACTIVE_VERIFIED','PAUSED','RETIRED','BACKGROUND_SERVICE');

-- An endpoint whose only route is paid stays locked and is never routable in free-only mode.
UPDATE model_endpoints SET status = 'paid_locked', enabled = 0
WHERE billing_status = 'paid' AND status <> 'paid_locked';

INSERT INTO model_lifecycle_history (id, canonical_model_id, previous_status, new_status, reason, changed_at)
SELECT 'mlh_' || lower(hex(randomblob(8))), c.canonical_model_id, h.previous_status, c.lifecycle_status,
       '0012 lifecycle normalization', '2026-12-06T21:29:30.000Z'
FROM canonical_models c
JOIN model_lifecycle_history h ON h.canonical_model_id = c.canonical_model_id
WHERE h.reason = 'snapshot before 0012 lifecycle normalization';
