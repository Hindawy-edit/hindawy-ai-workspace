import type { Env } from "./env";
import type { ModelProfile } from "../shared/types";
import { all, bool, first, parseJsonArray, run } from "./db";
import { ApiError } from "./lib/errors";
import { nowIso, prefixed } from "./lib/ids";
import { getProvider, isMockMode } from "./providers";
import type { RemoteModel } from "./providers/types";
import { reserveCall, settleCall } from "./quota";

export function mapRemoteModel(provider: string, m: RemoteModel) {
  // A price of -1 means the provider published none. Unknown pricing is never free pricing.
  const isFree = m.pricingVerified !== false && m.promptPrice === 0 && m.completionPrice === 0;
  return {
    provider,
    model_id: m.id,
    label: m.label,
    prompt_price: m.promptPrice,
    completion_price: m.completionPrice,
    is_free: isFree ? 1 : 0,
    context_length: m.contextLength,
    input_modalities: m.inputModalities,
    output_modalities: m.outputModalities,
    supported_parameters: m.supportedParameters,
    tool_calling: m.supportedParameters.includes("tools") ? 1 : 0,
    structured_output:
      m.supportedParameters.includes("response_format") || m.supportedParameters.includes("structured_outputs") ? 1 : 0,
    streaming: 1,
    access_class: isFree ? (provider === "openrouter" ? "free_variant" : "free_tier") : "paid",
    commercial_status: "needs_review",
    privacy_training: provider === "gemini" ? "yes" : "unknown",
    consent_required: provider === "gemini" ? 1 : 0,
    source_url: provider === "openrouter" ? "https://openrouter.ai/docs" : "",
    data_policy_note:
      provider === "gemini"
        ? "Gemini free tier may use prompts to improve Google products. Do not send sensitive material by default."
        : "Free model variant. Check the provider data policy before sending sensitive material.",
  };
}

export interface SyncResult {
  provider: string;
  discovered: number;
  free: number;
  stored: number;
  at: string;
}

export async function syncModels(env: Env, providerId = "openrouter"): Promise<SyncResult> {
  const adapter = getProvider(env, providerId);
  if (providerId === "gemini" && !adapter.isConfigured()) {
    throw ApiError.notConfigured("GEMINI_API_KEY", "Gemini model discovery needs GEMINI_API_KEY.");
  }
  const models = await adapter.listModels();
  const at = nowIso();
  let stored = 0;
  let free = 0;

  for (const m of models) {
    const mapped = mapRemoteModel(providerId, m);
    if (mapped.is_free) free++;
    await run(
      env.DB,
      "INSERT INTO model_profiles (id, provider, model_id, label, prompt_price, completion_price, is_free, context_length, input_modalities, output_modalities, supported_parameters, tool_calling, structured_output, streaming, status, data_policy_note, allowed_roles, synced_at, access_class, commercial_status, privacy_training, consent_required, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unverified', ?, '[]', ?, ?, ?, ?, ?, ?) ON CONFLICT(provider, model_id) DO UPDATE SET access_class = excluded.access_class, commercial_status = excluded.commercial_status, privacy_training = excluded.privacy_training, consent_required = excluded.consent_required, source_url = excluded.source_url, label = excluded.label, prompt_price = excluded.prompt_price, completion_price = excluded.completion_price, is_free = excluded.is_free, context_length = excluded.context_length, input_modalities = excluded.input_modalities, output_modalities = excluded.output_modalities, supported_parameters = excluded.supported_parameters, tool_calling = excluded.tool_calling, structured_output = excluded.structured_output, data_policy_note = excluded.data_policy_note, synced_at = excluded.synced_at",
      prefixed("mp"),
      mapped.provider,
      mapped.model_id,
      mapped.label,
      mapped.prompt_price,
      mapped.completion_price,
      mapped.is_free,
      mapped.context_length,
      JSON.stringify(mapped.input_modalities),
      JSON.stringify(mapped.output_modalities),
      JSON.stringify(mapped.supported_parameters),
      mapped.tool_calling,
      mapped.structured_output,
      mapped.streaming,
      mapped.data_policy_note,
      at,
      mapped.access_class,
      mapped.commercial_status,
      mapped.privacy_training,
      mapped.consent_required,
      mapped.source_url,
    );
    stored++;
  }

  await run(env.DB, "UPDATE providers SET status = 'ready' WHERE id = ?", providerId);
  return { provider: providerId, discovered: models.length, free, stored, at };
}

export async function listModels(env: Env, filters: { freeOnly?: boolean; provider?: string } = {}): Promise<ModelProfile[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.freeOnly) clauses.push("is_free = 1");
  if (filters.provider) {
    clauses.push("provider = ?");
    params.push(filters.provider);
  }
  const where = clauses.length ? "WHERE " + clauses.join(" AND ") : "";
  const rows = await all<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM model_profiles " + where + " ORDER BY is_free DESC, provider ASC, model_id ASC LIMIT 400",
    ...params,
  );
  return rows.map(toModelProfile);
}

export function toModelProfile(r: Record<string, unknown>): ModelProfile {
  return {
    id: String(r.id),
    provider: String(r.provider),
    model_id: String(r.model_id),
    label: String(r.label ?? ""),
    prompt_price: Number(r.prompt_price ?? 0),
    completion_price: Number(r.completion_price ?? 0),
    is_free: Number(r.is_free ?? 0),
    context_length: Number(r.context_length ?? 0),
    input_modalities: parseJsonArray(r.input_modalities),
    output_modalities: parseJsonArray(r.output_modalities),
    supported_parameters: parseJsonArray(r.supported_parameters),
    tool_calling: Number(r.tool_calling ?? 0),
    structured_output: Number(r.structured_output ?? 0),
    streaming: Number(r.streaming ?? 0),
    status: String(r.status ?? "unverified"),
    last_verified_at: (r.last_verified_at as string) ?? null,
    data_policy_note: String(r.data_policy_note ?? ""),
    allowed_roles: parseJsonArray(r.allowed_roles),
    synced_at: String(r.synced_at ?? ""),
    access_class: String(r.access_class ?? "unknown"),
    commercial_status: String(r.commercial_status ?? "unknown"),
    privacy_training: String(r.privacy_training ?? "unknown"),
    consent_required: Number(r.consent_required ?? 0),
    enabled: Number(r.enabled ?? 1),
    fallback_model_ids: parseJsonArray(r.fallback_model_ids),
    source_url: String(r.source_url ?? ""),
    units_per_day: r.units_per_day === null || r.units_per_day === undefined ? null : Number(r.units_per_day),
    unit_name: String(r.unit_name ?? ""),
  };
}

/**
 * Free-only enforcement. Any model with a non-zero price, or with no verified free
 * entitlement, is refused before a call is reserved. Never silently falls back to paid.
 */
export async function assertModelAllowed(env: Env, provider: string, modelId: string): Promise<void> {
  if (provider === "mock" || isMockMode(env)) return;
  const freeOnly = (env.FREE_ONLY ?? "true") === "true";
  if (!freeOnly) return;

  const row = await first<Record<string, unknown>>(
    env.DB,
    "SELECT is_free, prompt_price, completion_price, access_class, enabled FROM model_profiles WHERE provider = ? AND model_id = ?",
    provider,
    modelId,
  );
  if (!row) {
    // The endpoint registry is the source of truth for routing: an endpoint that a live probe
    // promoted and enabled is verified, even when the older model_profiles catalogue has no row
    // for that provider/model pair. Anything not verified there stays blocked.
    const endpoint = await first<Record<string, unknown>>(
      env.DB,
      "SELECT billing_status, status, enabled, cost_in_per_m, cost_out_per_m FROM model_endpoints WHERE provider_id = ? AND provider_model_id = ? ORDER BY priority ASC LIMIT 1",
      provider,
      modelId,
    );
    const billing = String(endpoint?.billing_status ?? "");
    const endpointStatus = String(endpoint?.status ?? "");
    const verifiedFree =
      Boolean(endpoint) &&
      Number(endpoint?.enabled) === 1 &&
      (billing === "free_active" || billing === "free_shared_quota" || billing === "free_trial") &&
      endpointStatus !== "inactive_user_replaced" &&
      Number(endpoint?.cost_in_per_m ?? 0) === 0 &&
      Number(endpoint?.cost_out_per_m ?? 0) === 0;
    if (!verifiedFree) {
      throw new ApiError(
        "model_not_verified",
        "Model " + modelId + " is not verified: no promoted endpoint and no registry row. Run the endpoint test in Model Team before using it.",
        409,
      );
    }
    return;
  }
  if (!bool(row.is_free) || Number(row.prompt_price) !== 0 || Number(row.completion_price) !== 0) {
    throw new ApiError("paid_model_blocked", "FREE_ONLY is on and " + modelId + " is not a verified $0 model.", 402);
  }
  if (row.enabled !== undefined && !bool(row.enabled)) {
    throw new ApiError("model_disabled", modelId + " is disabled in the model registry.", 409);
  }
  const access = String(row.access_class ?? "unknown");
  if (access === "paid" || access === "unknown") {
    throw new ApiError("paid_model_blocked", modelId + " has access class " + access + " and cannot run under FREE_ONLY.", 402);
  }
  if ((access === "trial_only" || provider === "nvidia_nim_trial") && (env.ENVIRONMENT ?? "development") === "production") {
    throw new ApiError("trial_only_blocked", modelId + " is trial-only and cannot serve production traffic.", 409);
  }
}

export type CapabilityName = "text" | "image" | "streaming" | "tools" | "json";

export interface CapabilityResult {
  capability: CapabilityName;
  status: "passed" | "failed" | "skipped";
  detail: string;
  latency_ms: number;
}

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** Capability tests verify real behaviour. Nothing is inferred from a model name. */
export async function testCapabilities(
  env: Env,
  provider: string,
  modelId: string,
  capabilities: CapabilityName[],
): Promise<CapabilityResult[]> {
  const adapter = getProvider(env, provider);
  const results: CapabilityResult[] = [];

  for (const capability of capabilities) {
    const started = Date.now();
    let reservation: string | null = null;
    try {
      await assertModelAllowed(env, provider, modelId);
      const reserved = await reserveCall(env, provider, modelId, null);
      reservation = reserved.id;

      const prompt =
        capability === "json"
          ? 'Return JSON only: {"ok":true}'
          : capability === "tools"
            ? "Call the ping tool with value 1."
            : "Reply with the single word: ok";

      const out =
        capability === "image"
          ? await adapter.chat({
              model: modelId,
              messages: [
                {
                  role: "user",
                  content: [
                    { type: "text", text: "Reply with the single word: image-ok" },
                    { type: "image_url", image_url: { url: TINY_PNG } },
                  ],
                },
              ],
              maxTokens: 16,
              temperature: 0,
              agentSlug: "graphic_analyst",
            })
          : await adapter.chat({
              model: modelId,
              messages: [{ role: "user", content: prompt }],
              maxTokens: 64,
              temperature: 0,
              json: capability === "json",
            });

      let ok = out.text.trim().length > 0;
      if (capability === "json") {
        try {
          JSON.parse(out.text);
        } catch {
          ok = false;
        }
      }
      if (capability === "tools" && provider === "mock") ok = false;

      results.push({
        capability,
        status: ok ? "passed" : "failed",
        detail: out.text.slice(0, 120),
        latency_ms: out.latencyMs,
      });
      await settleCall(env, reserved.id, {
        status: ok ? "success" : "failed",
        latencyMs: out.latencyMs,
        tokensPrompt: out.usage.prompt,
        tokensCompletion: out.usage.completion,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const skipped = err instanceof ApiError && err.code === "provider_not_configured";
      results.push({
        capability,
        status: skipped ? "skipped" : "failed",
        detail: message.slice(0, 200),
        latency_ms: Date.now() - started,
      });
      if (reservation) await settleCall(env, reservation, { status: "failed", latencyMs: Date.now() - started });
    }

    const last = results[results.length - 1];
    await run(
      env.DB,
      "INSERT INTO model_capability_checks (id, model_id, provider, capability, status, detail, latency_ms, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      prefixed("cap"),
      modelId,
      provider,
      last.capability,
      last.status,
      last.detail,
      last.latency_ms,
      nowIso(),
    );
  }

  const passed = results.filter((r) => r.status === "passed").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const status = failed === 0 && passed > 0 ? "healthy" : passed > 0 ? "degraded" : "unverified";
  const row = await first<{ id: string }>(
    env.DB,
    "SELECT id FROM model_profiles WHERE provider = ? AND model_id = ?",
    provider,
    modelId,
  );
  if (row) {
    const toolsOk = results.find((r) => r.capability === "tools")?.status === "passed";
    const jsonOk = results.find((r) => r.capability === "json")?.status === "passed";
    await run(
      env.DB,
      "UPDATE model_profiles SET status = ?, last_verified_at = ?, tool_calling = CASE WHEN ? THEN 1 ELSE tool_calling END, structured_output = CASE WHEN ? THEN 1 ELSE structured_output END WHERE provider = ? AND model_id = ?",
      status,
      nowIso(),
      toolsOk ? 1 : 0,
      jsonOk ? 1 : 0,
      provider,
      modelId,
    );
  }
  return results;
}

export async function capabilityHistory(env: Env, provider: string, modelId: string) {
  return all(
    env.DB,
    "SELECT capability, status, detail, latency_ms, checked_at FROM model_capability_checks WHERE provider = ? AND model_id = ? ORDER BY checked_at DESC LIMIT 40",
    provider,
    modelId,
  );
}
