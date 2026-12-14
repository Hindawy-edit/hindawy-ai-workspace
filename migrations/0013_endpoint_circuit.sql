-- 0013 — circuit breaker state for provider endpoints (sixth change order, section 3).
-- A failing endpoint is paused instead of being retried on every request, and it returns to
-- routing only after a manual health check reaches the consecutive-success threshold and an
-- explicit resume. Rollback: drop the four added columns; no existing data is changed.
ALTER TABLE model_endpoints ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_endpoints ADD COLUMN consecutive_successes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE model_endpoints ADD COLUMN paused_reason TEXT;
ALTER TABLE model_endpoints ADD COLUMN paused_at TEXT;

INSERT OR REPLACE INTO workspace_settings (key, value, updated_at) VALUES
 ('circuit_breaker_policy', '{"failure_threshold":3,"promotion_success_threshold":2,"note":"503 and 5xx failures pause an endpoint after 3 consecutive failures. Promotion back to routing needs 2 consecutive passing health checks and an explicit resume.","updated_at":"2026-12-06T21:32:00.000Z"}', '2026-12-06T21:32:00.000Z');
