-- 0011: output budgets that fit the work each agent actually does.
--
-- The planner was capped at 1200 output tokens, so a real plan (intent, summary, three tasks,
-- acceptance criteria) was cut off mid-object and failed validation; every run then fell back
-- to the one-task deterministic plan. Evidence: run_01M96J9GNMJZPT2FH6Q0JZPT2F recorded
-- plan.notes "fallback-plan" and its synthesis reported the planner output as truncated.
--
-- Only budgets and timeouts change here. No prompt, model binding or routing rule is touched.

UPDATE agents SET max_output_tokens = 4000, timeout_ms = 120000, updated_at = '2026-12-06T22:58:00.000Z', version = version + 1
WHERE slug = 'planner';

UPDATE agents SET max_output_tokens = 4000, timeout_ms = 120000, updated_at = '2026-12-06T22:58:00.000Z', version = version + 1
WHERE slug = 'synthesizer';

UPDATE agents SET max_output_tokens = 3000, updated_at = '2026-12-06T22:58:00.000Z', version = version + 1
WHERE slug = 'execution_agent';

UPDATE agents SET max_output_tokens = 2400, updated_at = '2026-12-06T22:58:00.000Z', version = version + 1
WHERE slug IN ('creative_researcher', 'general_researcher');
