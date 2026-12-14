/**
 * Change 2.5 (amended): strict role eligibility with bounded endpoint recovery.
 *
 * Three kinds of trouble are kept apart, because they lead to different routing:
 *  - a temporary endpoint failure (502/503/504, endpoint timeout) is a bounded cooldown that ends in
 *    one recovery probe, never a permanent removal;
 *  - provider-wide quota exhaustion blocks every endpoint on that provider until a reliable reset is
 *    recorded, and no cooldown expiry or model-specific probe may bypass it;
 *  - configuration failures (credentials, permissions, disabled, unverified, paid or unknown billing)
 *    are permanent until someone fixes them.
 */

export const ENDPOINT_COOLDOWN_BASE_MS = 30_000;
export const ENDPOINT_COOLDOWN_MAX_MS = 300_000;
export const ENDPOINT_COOLDOWN_MULTIPLIER = 2;
export const ENDPOINT_PROBE_TIMEOUT_MS = 10_000;
export const ENDPOINT_PROBE_MAX_ATTEMPTS = 1;
export const ENDPOINT_PROBE_SUCCESS_THRESHOLD = 1;
export const ENDPOINT_PROBE_CONCURRENCY = 1;
export const ENDPOINT_PROBE_BUDGET_PER_HOUR = 3;

export type EndpointState =
  | "healthy"
  | "cooldown"
  | "recovery_probe_pending"
  | "recovery_probe_running"
  | "disabled"
  | "configuration_blocked"
  | "provider_quota_blocked";

/** Bounded exponential cooldown: 30s, 60s, 120s, 240s, then 300s. */
export function cooldownMs(consecutiveFailures: number): number {
  const n = Math.max(1, Math.floor(consecutiveFailures));
  return Math.min(ENDPOINT_COOLDOWN_BASE_MS * Math.pow(ENDPOINT_COOLDOWN_MULTIPLIER, n - 1), ENDPOINT_COOLDOWN_MAX_MS);
}

export interface EndpointFacts {
  enabled: boolean;
  billingStatus: string;
  endpointStatus: string;
  /** Consecutive temporary failures recorded for this endpoint (never per provider). */
  consecutiveFailures: number;
  /** When the last temporary failure happened. */
  lastFailureAt?: string | null;
  /** "idle" | "running": a probe already in flight blocks a second one. */
  probeState?: string | null;
  /** Probe timestamps inside the current hour, used for the 3-per-hour budget. */
  probesLastHour?: number;
  /** Set when the provider's account-wide quota is exhausted for the current window. */
  providerQuotaBlocked?: boolean;
}

const PERMANENT_STATUSES = new Set(["paid_locked", "unavailable", "unverified", "inactive_user_replaced", "disabled"]);
const FREE_BILLING = new Set(["free", "free_active", "free_shared_quota"]);

/**
 * The single place that decides what an endpoint is right now. Pure, so every branch is tested and
 * the router cannot drift from the policy.
 */
export function endpointState(facts: EndpointFacts, now = Date.now()): EndpointState {
  if (!facts.enabled) return "disabled";
  if (!FREE_BILLING.has(facts.billingStatus)) return "configuration_blocked";
  if (PERMANENT_STATUSES.has(facts.endpointStatus)) return "configuration_blocked";
  if (facts.providerQuotaBlocked) return "provider_quota_blocked";
  if (facts.consecutiveFailures <= 0) return "healthy";
  if (facts.probeState === "running") return "recovery_probe_running";
  const failedAt = facts.lastFailureAt ? Date.parse(facts.lastFailureAt) : Number.NaN;
  // A failure with no recorded clock (a row that predates the cooldown column) cannot be shown to be
  // cooling, and treating it as cooling forever would be the permanent removal this change removes.
  // It becomes probe-eligible instead, and the probe is what decides.
  if (!Number.isFinite(failedAt)) return "recovery_probe_pending";
  return now - failedAt < cooldownMs(facts.consecutiveFailures) ? "cooldown" : "recovery_probe_pending";
}

/** Ordinary role routing may only use a healthy endpoint. */
export function eligibleForRole(state: EndpointState): boolean {
  return state === "healthy";
}

export interface ProbeDecision {
  allowed: boolean;
  reason: string;
}

/** One probe per recovery cycle, one at a time, at most three scheduled per hour. */
export function canProbe(facts: EndpointFacts, now = Date.now()): ProbeDecision {
  const state = endpointState(facts, now);
  if (state === "provider_quota_blocked") return { allowed: false, reason: "provider quota is exhausted for this window" };
  if (state === "configuration_blocked" || state === "disabled") return { allowed: false, reason: "endpoint is not configurable into service by a probe" };
  if (state === "healthy") return { allowed: false, reason: "endpoint is already healthy" };
  if (state === "cooldown") return { allowed: false, reason: "cooldown has not expired" };
  if (state === "recovery_probe_running") return { allowed: false, reason: "a probe is already running for this endpoint" };
  if ((facts.probesLastHour ?? 0) >= ENDPOINT_PROBE_BUDGET_PER_HOUR) {
    return { allowed: false, reason: "probe budget of " + ENDPOINT_PROBE_BUDGET_PER_HOUR + " per hour is spent" };
  }
  return { allowed: true, reason: "cooldown expired: one recovery probe is permitted" };
}

/** After a probe: success restores the endpoint, failure restarts the bounded cooldown. */
export function afterProbe(facts: EndpointFacts, success: boolean): { consecutiveFailures: number; lastFailureAt: string | null } {
  if (success) return { consecutiveFailures: 0, lastFailureAt: null };
  return { consecutiveFailures: facts.consecutiveFailures + 1, lastFailureAt: new Date().toISOString() };
}

/**
 * Errors that are temporary for the endpoint itself, as opposed to provider-wide quota or a
 * configuration problem. A 429 is deliberately absent: it has to be classified from the response
 * body and headers, never from the status code alone.
 */
export function isTemporaryEndpointFailure(status: number | undefined, message: string): boolean {
  if (status === 502 || status === 503 || status === 504) return true;
  if (status === 429) return false;
  return /timeout|timed out|ECONNRESET|socket hang up|network/i.test(message) && !/quota|credit|billing/i.test(message);
}
