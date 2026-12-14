/**
 * Change 2.5 (amended): the single recovery probe an endpoint gets after its cooldown.
 *
 * The probe is operational, not user work: a fixed, harmless prompt, no user text, no attachments,
 * a ten second timeout, one attempt, one concurrent probe per endpoint, three per hour. It counts
 * against the provider's quota and against the zero-spend guard. A probe can never lift a
 * provider-wide quota block, because that block is checked before anything else.
 */
import type { Env } from "../env";
import { first, run } from "../db";
import { nowIso, prefixed } from "../lib/ids";
import { getProvider } from "../providers";
import { reserveCall, settleCall, blockedProviders } from "../quota";
import { recordEndpointFailure, recordEndpointSuccess } from "../registry/circuit";
import { assertZeroSpendRoute } from "./guard";
import { ENDPOINT_PROBE_TIMEOUT_MS, canProbe, endpointState, type EndpointFacts } from "./eligibility";

export interface ProbeResult {
  probed: boolean;
  outcome: "success" | "failed" | "skipped";
  reason: string;
}

const PROBE_PROMPT = "Reply with the single word OK.";

async function loadFacts(env: Env, endpointId: string): Promise<(EndpointFacts & { provider: string; model: string }) | null> {
  const row = await first<Record<string, unknown>>(
    env.DB,
    `SELECT endpoint_id, provider_id, provider_model_id, enabled, billing_status, status, consecutive_failures,
            last_failure_at, probe_state,
            (SELECT COUNT(*) FROM endpoint_probe_log l WHERE l.endpoint_id = model_endpoints.endpoint_id
              AND l.created_at >= datetime('now','-1 hour')) AS probes_last_hour
       FROM model_endpoints WHERE endpoint_id = ?`,
    endpointId,
  );
  if (!row) return null;
  const blocked = await blockedProviders(env);
  return {
    provider: String(row.provider_id),
    model: String(row.provider_model_id),
    enabled: Number(row.enabled) === 1,
    billingStatus: String(row.billing_status ?? ""),
    endpointStatus: String(row.status ?? ""),
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    lastFailureAt: row.last_failure_at ? String(row.last_failure_at) : null,
    probeState: row.probe_state ? String(row.probe_state) : "idle",
    probesLastHour: Number(row.probes_last_hour ?? 0),
    providerQuotaBlocked: blocked.has(String(row.provider_id)),
  };
}

export async function probeEndpoint(env: Env, endpointId: string): Promise<ProbeResult> {
  const facts = await loadFacts(env, endpointId);
  if (!facts) return { probed: false, outcome: "skipped", reason: "unknown endpoint" };

  const decision = canProbe(facts);
  if (!decision.allowed) {
    return { probed: false, outcome: "skipped", reason: decision.reason };
  }

  // One probe at a time per endpoint: the claim itself is the lock.
  const claim = await run(
    env.DB,
    "UPDATE model_endpoints SET probe_state = 'running', last_probe_at = ?, updated_at = ? WHERE endpoint_id = ? AND probe_state = 'idle'",
    nowIso(),
    nowIso(),
    endpointId,
  );
  const claimed = (claim as { meta?: { changes?: number } }).meta?.changes;
  if (typeof claimed === "number" && claimed === 0) {
    return { probed: false, outcome: "skipped", reason: "a probe is already running for this endpoint" };
  }

  const started = Date.now();
  let outcome: "success" | "failed" = "failed";
  let reason = "";
  let reservation: { id: string } | null = null;
  try {
    await assertZeroSpendRoute(env, { provider: facts.provider, model: facts.model, endpointId });
    reservation = await reserveCall(env, facts.provider, facts.model, null, { tokens: 64 });
    const adapter = getProvider(env, facts.provider);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ENDPOINT_PROBE_TIMEOUT_MS);
    try {
      const result = await adapter.chat({
        model: facts.model,
        messages: [{ role: "user", content: PROBE_PROMPT }],
        maxTokens: 16,
        signal: controller.signal,
      });
      outcome = result.text.trim().length > 0 ? "success" : "failed";
      reason = outcome === "success" ? "probe answered" : "probe returned no content";
      await settleCall(env, reservation.id, {
        status: outcome === "success" ? "success" : "failed",
        latencyMs: Date.now() - started,
        tokensPrompt: result.usage.prompt,
        tokensCompletion: result.usage.completion,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    outcome = "failed";
    reason = (err instanceof Error ? err.message : String(err)).slice(0, 200);
    if (reservation) {
      await settleCall(env, reservation.id, { status: "failed", latencyMs: Date.now() - started }).catch(() => undefined);
    }
  }

  if (outcome === "success") {
    await recordEndpointSuccess(env, endpointId);
  } else {
    await recordEndpointFailure(env, endpointId, "recovery probe failed: " + reason);
  }
  await run(env.DB, "UPDATE model_endpoints SET probe_state = 'idle' WHERE endpoint_id = ?", endpointId);
  await run(
    env.DB,
    "INSERT INTO endpoint_probe_log (id, endpoint_id, outcome, reason, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    prefixed("probe"),
    endpointId,
    outcome,
    reason.slice(0, 300),
    Date.now() - started,
    nowIso(),
  );
  return { probed: true, outcome, reason };
}

/** The state the router will see for an endpoint right now, for the API and the report. */
export async function endpointStateNow(env: Env, endpointId: string): Promise<string | null> {
  const facts = await loadFacts(env, endpointId);
  return facts ? endpointState(facts) : null;
}
