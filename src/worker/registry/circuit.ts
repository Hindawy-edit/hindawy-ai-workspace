import type { Env } from "../env";
import { first, run } from "../db";
import { nowIso } from "../lib/ids";

/**
 * Circuit breaker for provider endpoints (sixth change order, section 3).
 *
 * A 503 or 5xx from one endpoint is a transient availability failure, not proof the model is
 * gone. The endpoint is paused after a few consecutive failures so it stops being retried on
 * every request, and it only returns to routing after a manual health check reaches the
 * consecutive-success threshold and the owner resumes it explicitly. One lucky call never
 * promotes an endpoint back on its own.
 */
export const CIRCUIT_FAILURE_THRESHOLD = 3;
export const PROMOTION_SUCCESS_THRESHOLD = 2;

export interface CircuitState {
  endpoint_id: string;
  status: string;
  enabled: number;
  consecutive_failures: number;
  consecutive_successes: number;
  paused_reason: string | null;
  paused_at: string | null;
}

export async function circuitState(env: Env, endpointId: string): Promise<CircuitState | null> {
  return first<CircuitState>(
    env.DB,
    "SELECT endpoint_id, status, enabled, consecutive_failures, consecutive_successes, paused_reason, paused_at FROM model_endpoints WHERE endpoint_id = ?",
    endpointId,
  );
}

/**
 * Records one temporary failure.
 *
 * Change 2.5 (amended): a 502/503/504 is a bounded cooldown, not a verdict. The failure clock and
 * the consecutive counter belong to this endpoint alone, and the endpoint is never disabled here;
 * eligibility derives the cooldown from them.
 */
export async function recordEndpointFailure(env: Env, endpointId: string, reason: string): Promise<CircuitState | null> {
  const now = nowIso();
  await run(
    env.DB,
    `UPDATE model_endpoints
        SET consecutive_failures = consecutive_failures + 1, consecutive_successes = 0,
            health_status = 'failed', last_error = ?, last_failure_at = ?, probe_state = 'idle', updated_at = ?
      WHERE endpoint_id = ?`,
    reason.slice(0, 300),
    now,
    now,
    endpointId,
  );
  return circuitState(env, endpointId);
}

/** Records one success. Never promotes an endpoint back into routing by itself. */
export async function recordEndpointSuccess(env: Env, endpointId: string): Promise<CircuitState | null> {
  const now = nowIso();
  await run(
    env.DB,
    "UPDATE model_endpoints SET consecutive_failures = 0, consecutive_successes = consecutive_successes + 1, health_status = 'healthy', last_success_at = ?, last_error = '', last_failure_at = NULL, probe_state = 'idle', updated_at = ? WHERE endpoint_id = ?",
    now,
    now,
    endpointId,
  );
  return circuitState(env, endpointId);
}

export interface ResumeResult {
  resumed: boolean;
  reason: string;
  state: CircuitState | null;
}

/** Explicit resume. Requires the promotion threshold and a paused endpoint. */
export async function resumeEndpoint(env: Env, endpointId: string): Promise<ResumeResult> {
  const state = await circuitState(env, endpointId);
  if (!state) return { resumed: false, reason: "Unknown endpoint", state: null };
  if (state.status !== "degraded_paused") {
    return { resumed: false, reason: "Endpoint is not paused (" + state.status + ")", state };
  }
  if (state.consecutive_successes < PROMOTION_SUCCESS_THRESHOLD) {
    return {
      resumed: false,
      reason:
        "Needs " + PROMOTION_SUCCESS_THRESHOLD + " consecutive passing health checks first (currently " +
        state.consecutive_successes + ")",
      state,
    };
  }
  const now = nowIso();
  await run(
    env.DB,
    "UPDATE model_endpoints SET status = billing_status, enabled = 1, consecutive_failures = 0, paused_reason = NULL, paused_at = NULL, updated_at = ? WHERE endpoint_id = ? AND billing_status IN ('free_active','free_shared_quota','free_trial','unverified')",
    now,
    endpointId,
  );
  return { resumed: true, reason: "Resumed after a passing health check and an explicit request", state: await circuitState(env, endpointId) };
}

/**
 * A provider that answers "this model is unavailable for free" is not a transient failure: the
 * free slug is gone, so retrying it wastes every attempt. The endpoint is taken out of routing
 * with the provider's own words stored, and the call moves to another endpoint immediately.
 */
export async function markEndpointUnavailable(env: Env, endpointId: string, reason: string): Promise<CircuitState | null> {
  const now = nowIso();
  await run(
    env.DB,
    `UPDATE model_endpoints
        SET status = 'unavailable', enabled = 0, health_status = 'unavailable', last_error = ?,
            paused_reason = ?, paused_at = ?, updated_at = ?
      WHERE endpoint_id = ? AND status NOT IN ('paid_locked', 'inactive_user_replaced')`,
    reason.slice(0, 300),
    "Provider retired this endpoint: " + reason.slice(0, 160),
    now,
    now,
    endpointId,
  );
  return circuitState(env, endpointId);
}

/**
 * How long a transient pause lasts before the endpoint is offered to routing again.
 *
 * A 503 "engine at peak capacity" is not proof the model is gone, and a pause with no way back
 * removes a primary for good the first time a provider has a busy minute. After the cooldown the
 * endpoint is re-enabled with a clean counter; the breaker pauses it again if the next calls fail.
 */
export const PAUSE_COOLDOWN_MS = 30 * 60 * 1000;

/** Re-enables endpoints paused for longer than the cooldown. Returns how many were released. */
export async function releaseExpiredPauses(env: Env, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - PAUSE_COOLDOWN_MS).toISOString();
  const result = await run(
    env.DB,
    `UPDATE model_endpoints
        SET enabled = 1,
            status = CASE WHEN billing_status IN ('free','free_active','free_shared_quota','free_trial') THEN 'free_active' ELSE status END,
            health_status = 'unknown',
            consecutive_failures = 0,
            paused_reason = NULL,
            paused_at = NULL,
            updated_at = ?
      WHERE status = 'degraded_paused' AND paused_at IS NOT NULL AND paused_at < ?`,
    nowIso(),
    cutoff,
  );
  const changes = (result as { meta?: { changes?: number } }).meta?.changes;
  return typeof changes === "number" ? changes : 0;
}
