import type { Env } from "../env";
import { all, first, run } from "../db";
import { ApiError } from "../lib/errors";
import { nowIso } from "../lib/ids";
import { getProvider } from "../providers";
import { PROVIDER_LIMITS, reserveCall, settleCall, usageSnapshot } from "../quota";
import type { EndpointCandidate, BillingStatus } from "../routing/endpoints";
import { quotaBucket, requiredModalitiesFor, selectEndpoint, type EndpointSelection } from "../routing/endpoints";
import type { AgentRecord } from "../../shared/types";

function arr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v !== "string" || !v) return [];
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function toEndpoint(r: Record<string, unknown>): EndpointCandidate & Record<string, unknown> {
  // Raw row first, then the parsed fields on top: the row stores JSON as text, and the
  // page and the router both need real arrays.
  return {
    ...r,
    endpoint_id: String(r.endpoint_id),
    canonical_model_id: String(r.canonical_model_id),
    provider_id: String(r.provider_id),
    provider_model_id: String(r.provider_model_id),
    protocol: String(r.protocol ?? "openai-compatible"),
    billing_status: String(r.billing_status ?? "unverified"),
    status: String(r.status ?? "unverified"),
    enabled: Number(r.enabled ?? 0),
    priority: Number(r.priority ?? 100),
    input_modalities: arr(r.input_modalities),
    output_modalities: arr(r.output_modalities),
    supports_images: Number(r.supports_images ?? 0),
    supports_video: Number(r.supports_video ?? 0),
    supports_audio: Number(r.supports_audio ?? 0),
    supports_tools: Number(r.supports_tools ?? 0),
    supports_json_mode: Number(r.supports_json_mode ?? 0),
    data_use_policy: String(r.data_use_policy ?? "unknown"),
  } as EndpointCandidate & Record<string, unknown>;
}

export interface TeamModel {
  model: Record<string, unknown>;
  endpoints: ReturnType<typeof toEndpoint>[];
}

/** One card per canonical model, every provider endpoint nested inside it. */
export async function listTeam(env: Env): Promise<TeamModel[]> {
  const models = await all<Record<string, unknown>>(env.DB, "SELECT * FROM canonical_models ORDER BY display_name ASC");
  const endpoints = await all<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM model_endpoints ORDER BY canonical_model_id ASC, priority ASC, provider_id ASC",
  );
  return models.map((m) => ({
    model: m,
    endpoints: endpoints.filter((e) => e.canonical_model_id === m.canonical_model_id).map(toEndpoint),
  }));
}

export async function endpointsFor(env: Env, canonicalId: string): Promise<ReturnType<typeof toEndpoint>[]> {
  const rows = await all<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM model_endpoints WHERE canonical_model_id = ? ORDER BY priority ASC",
    canonicalId,
  );
  return rows.map(toEndpoint);
}

export async function allEndpoints(env: Env): Promise<ReturnType<typeof toEndpoint>[]> {
  const rows = await all<Record<string, unknown>>(env.DB, "SELECT * FROM model_endpoints ORDER BY priority ASC, provider_id ASC");
  return rows.map(toEndpoint);
}

export async function exhaustedAccounts(env: Env): Promise<string[]> {
  const snapshot = await usageSnapshot(env);
  const buckets = new Set<string>();
  for (const p of snapshot) {
    if (p.perDay !== null && p.remainingToday !== null && p.remainingToday <= 0) buckets.add(quotaBucket(p.provider));
  }
  return [...buckets];
}

export interface EndpointRoute {
  provider: string;
  model: string;
  endpoint_id: string;
  canonical_model_id: string;
  note: string;
}

/**
 * Route for one agent call: its canonical model's endpoints first, then the rest of the team.
 * Eligibility is enforced here, server-side, before any request leaves the backend.
 */
export async function chooseEndpointRoute(
  env: Env,
  agent: AgentRecord,
  options: { exclude?: string[] } = {},
): Promise<{ route: EndpointRoute | null; selection: EndpointSelection }> {
  const excluded = new Set(options.exclude ?? []);
  const candidates = (await allEndpoints(env)).filter((e) => !excluded.has(e.endpoint_id));
  // The role binding is the canonical model on the agent row. It is read from the loaded
  // record, never from a default: an empty binding used to let the lowest-priority endpoint of
  // any model win, which routed the planner and the synthesizer onto the fast worker model.
  const canonicalId = agent.canonical_model_id ?? "";
  // The agent's own model keeps its priority band; every other model is shifted behind it,
  // so a role's primary model wins over a lower-priority endpoint of an unrelated model.
  const ordered = [
    ...candidates.filter((e) => canonicalId && e.canonical_model_id === canonicalId),
    ...candidates.filter((e) => !canonicalId || e.canonical_model_id !== canonicalId).map((e) => ({ ...e, priority: e.priority + 1000 })),
  ];
  const selection = selectEndpoint(ordered, {
    production: (env.ENVIRONMENT ?? "development") === "production",
    required: requiredModalitiesFor(agent.input_modalities),
    exhausted: await exhaustedAccounts(env),
  });
  if (!selection.chosen) return { route: null, selection };
  const chosen = selection.chosen;
  const sameModel = chosen.canonical_model_id === canonicalId;
  return {
    route: {
      provider: chosen.provider_id,
      model: chosen.provider_model_id,
      endpoint_id: chosen.endpoint_id,
      canonical_model_id: chosen.canonical_model_id,
      note: sameModel ? "canonical endpoint" : "fallback to another model in the team",
    },
    selection,
  };
}

export async function patchEndpoint(
  env: Env,
  endpointId: string,
  patch: { enabled?: boolean; priority?: number; billing_status?: BillingStatus },
): Promise<Record<string, unknown>> {
  const existing = await first<Record<string, unknown>>(env.DB, "SELECT * FROM model_endpoints WHERE endpoint_id = ?", endpointId);
  if (!existing) throw ApiError.notFound("Endpoint");
  if (patch.enabled !== undefined) {
    await run(env.DB, "UPDATE model_endpoints SET enabled = ?, updated_at = ? WHERE endpoint_id = ?", patch.enabled ? 1 : 0, nowIso(), endpointId);
  }
  if (patch.priority !== undefined) {
    await run(env.DB, "UPDATE model_endpoints SET priority = ?, updated_at = ? WHERE endpoint_id = ?", patch.priority, nowIso(), endpointId);
  }
  if (patch.billing_status !== undefined) {
    // An operator can lock an endpoint, never unlock a paid one into the free router.
    if (patch.billing_status === "free_active" && Number(existing.cost_in_per_m ?? 0) > 0) {
      throw new ApiError("paid_endpoint_locked", "A priced endpoint cannot be marked free-active.", 409);
    }
    await run(
      env.DB,
      "UPDATE model_endpoints SET billing_status = ?, status = ?, updated_at = ? WHERE endpoint_id = ?",
      patch.billing_status,
      patch.billing_status,
      nowIso(),
      endpointId,
    );
  }
  const updated = await first<Record<string, unknown>>(env.DB, "SELECT * FROM model_endpoints WHERE endpoint_id = ?", endpointId);
  return toEndpoint(updated ?? {});
}

/**
 * The class a passing test promotes an endpoint into. A priced endpoint is never promoted into a
 * free class, and Workers AI is shared-quota because its allowance is account-wide, not per model.
 */
export function promotedStatusFor(ep: { provider_id: string; cost_in_per_m?: unknown; cost_out_per_m?: unknown }): {
  status: "free_active" | "free_shared_quota" | "paid_locked";
  enabled: 0 | 1;
} {
  const priced = Number(ep.cost_in_per_m ?? 0) > 0 || Number(ep.cost_out_per_m ?? 0) > 0;
  if (priced) return { status: "paid_locked", enabled: 0 };
  if (ep.provider_id === "cloudflare") return { status: "free_shared_quota", enabled: 1 };
  return { status: "free_active", enabled: 1 };
}

export interface EndpointTestResult {
  endpoint_id: string;
  provider: string;
  model: string;
  status: "passed" | "failed" | "not_tested_credentials_missing";
  detail: string;
  latency_ms: number;
  http_status: number | null;
}

/**
 * A minimal live request. A catalogue listing proves nothing; only this promotes an endpoint
 * from unverified to free_active, and only the provider's own answer can do it.
 */
export async function testEndpoint(env: Env, endpointId: string, prompt = "Reply with the single word: ok"): Promise<EndpointTestResult> {
  const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM model_endpoints WHERE endpoint_id = ?", endpointId);
  if (!row) throw ApiError.notFound("Endpoint");
  const ep = toEndpoint(row);
  const adapter = getProvider(env, ep.provider_id);
  if (!adapter.isConfigured()) {
    await run(env.DB, "UPDATE model_endpoints SET last_error = ?, updated_at = ? WHERE endpoint_id = ?", "credentials missing: " + (adapter.missingSecret ?? "unknown"), nowIso(), endpointId);
    return {
      endpoint_id: endpointId,
      provider: ep.provider_id,
      model: ep.provider_model_id,
      status: "not_tested_credentials_missing",
      detail: "No credential configured for " + ep.provider_id + " (" + (adapter.missingSecret ?? "unknown") + ").",
      latency_ms: 0,
      http_status: null,
    };
  }
  const started = Date.now();
  let reservation: string | null = null;
  try {
    const reserved = await reserveCall(env, ep.provider_id, ep.provider_model_id, null);
    reservation = reserved.id;
    const out = await adapter.chat({
      model: ep.provider_model_id,
      messages: [{ role: "user", content: prompt }],
      // Reasoning models need headroom: a tiny cap produces reasoning and no content.
      maxTokens: 256,
      temperature: 0,
    });
    await settleCall(env, reserved.id, {
      status: "success",
      latencyMs: out.latencyMs,
      tokensPrompt: out.usage.prompt,
      tokensCompletion: out.usage.completion,
    });
    // A passing test promotes the endpoint into the free class it actually belongs to, and a
    // promoted endpoint is enabled: verified but switched off is a dead end for routing.
    // A priced endpoint is never promoted into a free class, whatever the call returned.
    const { status: promoted, enabled } = promotedStatusFor(ep);
    await run(
      env.DB,
      "UPDATE model_endpoints SET billing_status = ?, status = ?, enabled = ?, health_status = 'healthy', last_success_at = ?, verified_at = ?, last_error = '', updated_at = ? WHERE endpoint_id = ? AND billing_status IN ('unverified','free_active','free_shared_quota','free_trial')",
      promoted,
      promoted,
      enabled,
      nowIso(),
      nowIso(),
      nowIso(),
      endpointId,
    );
    return {
      endpoint_id: endpointId,
      provider: ep.provider_id,
      model: ep.provider_model_id,
      status: "passed",
      detail: out.text.slice(0, 160),
      latency_ms: out.latencyMs,
      http_status: 200,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const httpStatus = (err as { status?: number }).status ?? null;
    if (reservation) await settleCall(env, reservation, { status: "failed", latencyMs: Date.now() - started });
    await run(
      env.DB,
      "UPDATE model_endpoints SET health_status = 'failed', last_error = ?, updated_at = ? WHERE endpoint_id = ?",
      message.slice(0, 300),
      nowIso(),
      endpointId,
    );
    return {
      endpoint_id: endpointId,
      provider: ep.provider_id,
      model: ep.provider_model_id,
      status: "failed",
      detail: message.slice(0, 300),
      latency_ms: Date.now() - started,
      http_status: httpStatus,
    };
  }
}

export async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM workspace_settings WHERE key = ?", key);
  return row?.value ?? null;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await run(
    env.DB,
    "INSERT INTO workspace_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    key,
    value,
    nowIso(),
  );
}

export function accountLimits() {
  return Object.entries(PROVIDER_LIMITS).map(([provider, limit]) => ({
    provider,
    bucket: quotaBucket(provider),
    perDay: limit.perDay,
    perMinute: limit.perMinute,
    softPerDay: limit.softPerDay ?? null,
    tokensPerDay: limit.tokensPerDay ?? null,
    tokensPerMinute: limit.tokensPerMinute ?? null,
    unitsPerDay: limit.unitsPerDay ?? null,
    unitName: limit.unitName ?? "",
    note: limit.note,
  }));
}
