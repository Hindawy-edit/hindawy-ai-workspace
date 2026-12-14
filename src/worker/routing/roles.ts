/**
 * Role-based routing (architecture order sections 5-6).
 *
 * A role has an explicit, ordered chain of canonical models. Only models on that chain may serve
 * the role, and a model is skipped rather than downgraded when it cannot take the task: paid
 * endpoints, retired models, open circuits, missing modalities and explicitly excluded endpoints.
 * There is no "any enabled model" fallback here, because that is how a text model ends up being
 * handed an image.
 */

import { all, first } from "../db";
import { providerCapacity } from "../quota";
import { releaseExpiredPauses } from "../registry/circuit";
import { eligibleForRole, endpointState } from "./eligibility";

/**
 * The billing statuses that mean "this call spends nothing": the only ones routing may use.
 * free_trial is deliberately absent. A trial is a free period attached to an account that can start
 * charging when it ends, and the project rule is zero spending, so a trial endpoint is never routed
 * to. No endpoint carries that status today, which is why this changes no current behaviour.
 */
export const FREE_BILLING_STATUSES = new Set(["free", "free_active", "free_shared_quota"]);

export type RoleKey =
  | "planner"
  | "coding"
  | "research"
  | "review"
  | "synthesis"
  | "classification"
  | "visual"
  | "video"
  | "audio";

export interface RoleCandidate {
  endpoint_id: string;
  canonical_model_id: string;
  provider_id: string;
  provider_model_id: string;
  enabled: boolean;
  /** "free" is the only billing status this app may use. */
  billing_status: string;
  lifecycle_status: string;
  endpoint_status: string;
  /** Endpoint health as the registry last recorded it; "failed" starts a cooldown. */
  health_status?: string;
  /** Consecutive failures the breaker has recorded; at the threshold the endpoint is paused. */
  consecutive_failures?: number;
  /** When the endpoint row last changed, which for a failed endpoint is when it failed. */
  updated_at?: string | null;
  /** Clock of the last temporary failure, which is what the bounded cooldown is measured from. */
  last_failure_at?: string | null;
  /** "idle" | "running": a probe already in flight blocks a second one. */
  probe_state?: string | null;
  /** Probes scheduled in the last hour, for the 3-per-hour budget. */
  probes_last_hour?: number;
  input_modalities: string[];
  circuit_open?: boolean;
  /** Measured median latency, when one exists. */
  latency_ms?: number | null;
}

export interface RoleRouteRequest {
  role: RoleKey;
  chain: string[];
  /** Modalities the task actually needs, e.g. ["text"] or ["text","image"]. */
  needs: string[];
  /** Endpoints already tried in this call. */
  excluded?: string[];
  /** Providers whose account is spent or failing in this call: every model on them is skipped. */
  excludedProviders?: string[];
  /** Providers whose daily cap is already spent, with the reason to report. */
  exhaustedProviders?: Record<string, string>;
  /** Injected clock, so the failure cooldown is testable. */
  now?: number;
}

export interface Rejection {
  endpoint_id: string;
  reason: string;
}

export interface RoleRouteResult {
  role: RoleKey;
  chosen: RoleCandidate | null;
  rejections: Rejection[];
  /** Set when the chain itself is empty: the honest answer is that no endpoint exists. */
  reason?: string;
}

/**
 * Endpoint states that must never serve a call. An endpoint is not eligible because its parent model
 * is enabled: the endpoint's own status has to say it can serve.
 */
const BLOCKED_ENDPOINT_STATUSES = new Set([
  "unverified",
  "unavailable",
  "failed",
  "paused",
  "deprecated",
  "disabled",
  "paid_locked",
  "free_quota_exhausted",
  "free_quota_low",
  "free_credit_only",
  "inactive_user_replaced",
]);

function eligible(candidate: RoleCandidate, needs: string[], exhaustedProviders?: Record<string, string>): string | null {
  if (!candidate.enabled) return "endpoint disabled";
  const spent = exhaustedProviders?.[candidate.provider_id];
  if (spent) return "provider daily cap spent: " + spent;
  // Every free kind the registry uses. A paid, trial or unverified billing status is never eligible.
  if (!FREE_BILLING_STATUSES.has(candidate.billing_status)) return "billing status " + candidate.billing_status;
  if (BLOCKED_ENDPOINT_STATUSES.has(candidate.endpoint_status)) return "endpoint status " + candidate.endpoint_status;
  // Change 2.5: a failed endpoint stays out until recovery is recorded explicitly.
  // Change 2.5 (amended): a temporary failure is a bounded cooldown that ends in one recovery
  // probe, so a 503 no longer removes an endpoint until someone intervenes by hand. Only a healthy
  // endpoint serves ordinary work; a probe-eligible one waits for its single probe.
  const state = endpointState({
    enabled: candidate.enabled,
    billingStatus: candidate.billing_status,
    endpointStatus: candidate.endpoint_status,
    consecutiveFailures: candidate.consecutive_failures ?? 0,
    lastFailureAt: candidate.last_failure_at ?? null,
    probeState: candidate.probe_state ?? "idle",
    probesLastHour: candidate.probes_last_hour ?? 0,
  });
  if (!eligibleForRole(state)) return "endpoint state " + state;
  // Qualification is a property of the model record, not of the endpoint's enabled flag.
  if (candidate.lifecycle_status === "RETIRED") return "model retired";
  if (candidate.lifecycle_status === "PAUSED") return "model paused";
  if (!candidate.lifecycle_status.startsWith("ACTIVE")) return "model not qualified: " + candidate.lifecycle_status;
  if (candidate.circuit_open) return "endpoint paused by the breaker";
  const missing = needs.filter((need) => !candidate.input_modalities.includes(need));
  if (missing.length) return "missing input modality: " + missing.join(", ");
  return null;
}

export function resolveRoleRoute(candidates: RoleCandidate[], request: RoleRouteRequest): RoleRouteResult {
  const rejections: Rejection[] = [];
  if (request.chain.length === 0) {
    return { role: request.role, chosen: null, rejections, reason: "No qualified endpoint exists for " + request.role + "." };
  }
  const excluded = new Set(request.excluded ?? []);
  const excludedProviders = new Set(request.excludedProviders ?? []);
  for (const canonicalId of request.chain) {
    const group = candidates.filter((candidate) => candidate.canonical_model_id === canonicalId);
    if (group.length === 0) {
      rejections.push({ endpoint_id: canonicalId, reason: "no endpoint registered" });
      continue;
    }
    // Within one model, the fastest healthy endpoint wins; the registry priority is the tiebreak.
    const ordered = [...group].sort((a, b) => (a.latency_ms ?? Number.MAX_SAFE_INTEGER) - (b.latency_ms ?? Number.MAX_SAFE_INTEGER));
    for (const candidate of ordered) {
      if (excludedProviders.has(candidate.provider_id)) {
        rejections.push({ endpoint_id: candidate.endpoint_id, reason: "provider excluded for this call" });
        continue;
      }
      if (excluded.has(candidate.endpoint_id)) {
        rejections.push({ endpoint_id: candidate.endpoint_id, reason: "excluded for this call" });
        continue;
      }
      const why = eligible(candidate, request.needs, request.exhaustedProviders);
      if (why) {
        rejections.push({ endpoint_id: candidate.endpoint_id, reason: why });
        continue;
      }
      return { role: request.role, chosen: candidate, rejections };
    }
  }
  return {
    role: request.role,
    chosen: null,
    rejections,
    reason: "Every model on the " + request.role + " chain was ineligible for this call.",
  };
}

/** The role a specialist agent maps to, so an agent never has to name a model itself. */
export function roleForAgentRole(agentRole: string): RoleKey {
  const value = agentRole.toLowerCase();
  // The seeded agents are named by function, not by role key: the planner's role is "Orchestrator",
  // the evaluator's is "Scoring" and the execution agent's is "Execution". Without these three the
  // planner chain was never used, and both the planner and the evaluator silently ran on the
  // research chain because an unrecognized role falls through to it.
  if (value.includes("plan") || value.includes("orchestr")) return "planner";
  if (value.includes("scor")) return "review";
  if (value.includes("execut")) return "coding";
  if (value.includes("cod") || value.includes("engineer")) return "coding";
  if (value.includes("review") || value.includes("qa") || value.includes("quality") || value.includes("evaluator")) return "review";
  if (value.includes("synth")) return "synthesis";
  if (value.includes("classif") || value.includes("route")) return "classification";
  if (value.includes("video") || value.includes("motion")) return "video";
  if (value.includes("audio") || value.includes("speech")) return "audio";
  if (value.includes("visual") || value.includes("image") || value.includes("ocr")) return "visual";
  return "research";
}

/**
 * Server side of the role router: reads the role's chain from the database and resolves it against
 * the endpoints that actually exist. Returns null only when the role has no chain row at all, so a
 * caller can tell "no chain configured" apart from "every model on the chain was ineligible".
 */
export async function loadRoleRoute(
  env: import("../env").Env,
  options: { role: RoleKey; needs: string[]; excluded?: string[]; excludeProviders?: string[] },
): Promise<RoleRouteResult | null> {
  const chainRow = await first<{ chain: string }>(env.DB, "SELECT chain FROM role_routes WHERE role_key = ?", options.role);
  if (!chainRow) return null;
  const chain = (() => {
    try {
      const parsed = JSON.parse(chainRow.chain) as unknown;
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  })();
  if (chain.length === 0) {
    return { role: options.role, chosen: null, rejections: [], reason: "No qualified endpoint exists for " + options.role + "." };
  }
  const placeholders = chain.map(() => "?").join(", ");
  const rows = await all<{
    endpoint_id: string;
    canonical_model_id: string;
    provider_id: string;
    provider_model_id: string;
    enabled: number;
    billing_status: string;
    status: string;
    health_status: string;
    input_modalities: string;
    lifecycle_status: string;
    consecutive_failures: number | null;
    updated_at: string | null;
    last_failure_at: string | null;
    probe_state: string | null;
    probes_last_hour: number | null;
    latency_ms: number | null;
  }>(
    env.DB,
    `SELECT e.endpoint_id, e.canonical_model_id, e.provider_id, e.provider_model_id, e.enabled,
            e.billing_status, e.status, e.health_status, e.input_modalities, cm.lifecycle_status,
            e.consecutive_failures, e.updated_at, e.last_failure_at, e.probe_state,
            (SELECT COUNT(*) FROM endpoint_probe_log l WHERE l.endpoint_id = e.endpoint_id AND l.created_at >= datetime('now','-1 hour')) AS probes_last_hour,
            (SELECT CAST(AVG(ar.latency_ms) AS INTEGER) FROM agent_runs ar WHERE ar.model_id = e.provider_model_id AND ar.latency_ms IS NOT NULL) AS latency_ms
       FROM model_endpoints e JOIN canonical_models cm ON cm.canonical_model_id = e.canonical_model_id
      WHERE e.canonical_model_id IN (${placeholders})`,
    ...chain,
  );
  await releaseExpiredPauses(env);
  const candidates: RoleCandidate[] = rows.map((row) => ({
    endpoint_id: row.endpoint_id,
    canonical_model_id: row.canonical_model_id,
    provider_id: row.provider_id,
    provider_model_id: row.provider_model_id,
    enabled: Number(row.enabled) === 1,
    billing_status: row.billing_status,
    lifecycle_status: row.lifecycle_status,
    endpoint_status: row.status,
    health_status: row.health_status,
    consecutive_failures: Number(row.consecutive_failures ?? 0),
    updated_at: row.updated_at,
    last_failure_at: row.last_failure_at,
    probe_state: row.probe_state,
    probes_last_hour: Number(row.probes_last_hour ?? 0),
    input_modalities: (() => {
      try {
        const parsed = JSON.parse(row.input_modalities) as unknown;
        return Array.isArray(parsed) ? parsed.map(String) : ["text"];
      } catch {
        return ["text"];
      }
    })(),
    circuit_open: row.status === "paused" || row.status === "degraded_paused",
    latency_ms: row.latency_ms === null ? null : Number(row.latency_ms),
  }));
  const capacity = await providerCapacity(env);
  const exhaustedProviders: Record<string, string> = {};
  for (const [provider, state] of capacity) {
    if (state.exhausted) {
      exhaustedProviders[provider] = "used " + state.usedToday + " of " + (state.effectivePerDay ?? 0) + " for today";
    }
  }
  return resolveRoleRoute(candidates, {
    role: options.role,
    chain,
    needs: options.needs,
    excluded: options.excluded,
    excludedProviders: options.excludeProviders,
    exhaustedProviders,
  });
}
