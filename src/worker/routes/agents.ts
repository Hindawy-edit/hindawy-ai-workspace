import { Hono } from "hono";
import type { AppEnv } from "../env";
import { all, first, run } from "../db";
import { acquirePoolSlot, poolUsage, releasePoolSlot } from "../routing/pool";
import { ApiError } from "../lib/errors";
import { nowIso, prefixed } from "../lib/ids";
import { agentPatchSchema, modelPolicyPatchSchema, modelTestSchema } from "../../shared/schemas";
import { audit } from "../events";
import { toAgent } from "../agents/context";
import { callAgent } from "../agents/call";
import { capabilityHistory, listModels, syncModels, testCapabilities, toModelProfile } from "../registry";
import { PROVIDER_LIMITS, PROVIDER_POOLS, blockedProviders, recentUsage, usageSnapshot, windowKeyFor, type QuotaWindow } from "../quota";
import { probeEndpoint } from "../routing/recovery";
import { ACCOUNTING_NOTE, summarizeAttempts } from "../accounting";
import type { CapabilityName } from "../registry";
import { FREE_ONLY_POLICY, HYDROGEN_HARD_MAX } from "../routing/policy";
import { hydrogenSettings, hydrogenUsageToday } from "../routing/hydrogen";

export const agentRoutes = new Hono<AppEnv>();

agentRoutes.get("/agents", async (c) => {
  const rows = await all(c.env.DB, "SELECT * FROM agents ORDER BY created_at ASC");
  // The badge in Agent Studio used to show the assigned provider and model, which reads as what the
  // agent runs on. A live call tries the agent's role chain first, so the assigned pair is often not
  // what answered. Carry the answering endpoint of the last successful call beside it, so the two can
  // never be confused.
  const answered = await all<{
    agent_id: string;
    provider: string;
    model_id: string;
    endpoint_id: string | null;
    created_at: string;
  }>(
    c.env.DB,
    `SELECT p.agent_id, p.provider, p.model_id, p.endpoint_id, p.created_at
       FROM provider_attempts p
       JOIN (SELECT agent_id, MAX(created_at) AS at FROM provider_attempts WHERE status = 'success' GROUP BY agent_id) m
         ON m.agent_id = p.agent_id AND m.at = p.created_at`,
  );
  const lastAnswer = new Map(
    answered.map((a) => [
      a.agent_id,
      { provider: a.provider, model_id: a.model_id, endpoint_id: a.endpoint_id, at: a.created_at },
    ]),
  );
  return c.json({ agents: rows.map((r) => ({ ...toAgent(r), last_answer: lastAnswer.get(String(r.id)) ?? null })) });
});

agentRoutes.patch("/agents/:id", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const id = c.req.param("id");
  const body = agentPatchSchema.parse(await c.req.json());
  const existing = await first<Record<string, unknown>>(env.DB, "SELECT * FROM agents WHERE id = ?", id);
  if (!existing) throw ApiError.notFound("Agent");

  // A retired model stays readable in history but cannot be assigned to new work until the owner
  // re-enables it (sixth change order, lifecycle states).
  const nextModelId = String(body.model_id ?? existing.model_id);
  const nextProvider = String(body.provider ?? existing.provider);
  if (body.model_id || body.provider) {
    const retired = await first<{ display_name: string }>(
      env.DB,
      `SELECT cm.display_name FROM model_endpoints e JOIN canonical_models cm ON cm.canonical_model_id = e.canonical_model_id
        WHERE e.provider_model_id = ? AND e.provider_id = ? AND cm.lifecycle_status = 'RETIRED' LIMIT 1`,
      nextModelId,
      nextProvider,
    );
    if (retired) {
      throw new ApiError(
        "model_retired",
        retired.display_name + " is retired. Its past runs stay readable, but it cannot be assigned to new work until it is re-enabled.",
        409,
      );
    }
  }

  const promptChanged = typeof body.system_prompt === "string" && body.system_prompt !== existing.system_prompt;
  const nextVersion = promptChanged ? Number(existing.version) + 1 : Number(existing.version);

  await run(
    env.DB,
    "UPDATE agents SET name = ?, role = ?, description = ?, enabled = ?, provider = ?, model_id = ?, fallback_models = ?, system_prompt = ?, tools = ?, temperature = ?, max_output_tokens = ?, timeout_ms = ?, retries = ?, max_parallel = ?, daily_request_budget = ?, version = ?, updated_at = ? WHERE id = ?",
    body.name ?? existing.name,
    body.role ?? existing.role,
    body.description ?? existing.description,
    body.enabled === undefined ? existing.enabled : body.enabled ? 1 : 0,
    body.provider ?? existing.provider,
    body.model_id ?? existing.model_id,
    JSON.stringify(body.fallback_models ?? JSON.parse(String(existing.fallback_models ?? "[]"))),
    body.system_prompt ?? existing.system_prompt,
    JSON.stringify(body.tools ?? JSON.parse(String(existing.tools ?? "[]"))),
    body.temperature ?? existing.temperature,
    body.max_output_tokens ?? existing.max_output_tokens,
    body.timeout_ms ?? existing.timeout_ms,
    body.retries ?? existing.retries,
    body.max_parallel ?? existing.max_parallel,
    body.daily_request_budget ?? existing.daily_request_budget,
    nextVersion,
    nowIso(),
    id,
  );

  if (promptChanged) {
    await run(
      env.DB,
      "INSERT INTO agent_prompt_versions (id, agent_id, version, system_prompt, note, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      prefixed("pv"),
      id,
      nextVersion,
      String(body.system_prompt),
      "Edited in Agent Studio",
      nowIso(),
    );
  }

  await audit(env, "agent.updated", identity.email, id, { fields: Object.keys(body), prompt_version: nextVersion });
  const updated = await first<Record<string, unknown>>(env.DB, "SELECT * FROM agents WHERE id = ?", id);
  return c.json({ agent: updated ? toAgent(updated) : null });
});

agentRoutes.get("/agents/:id/prompts", async (c) => {
  const rows = await all(
    c.env.DB,
    "SELECT version, system_prompt, note, created_at FROM agent_prompt_versions WHERE agent_id = ? ORDER BY version DESC LIMIT 20",
    c.req.param("id"),
  );
  return c.json({ versions: rows });
});


/**
 * A self-test is a real provider call, and both agent_runs and provider_attempts carry foreign keys to
 * a real workflow_runs row, whose project and conversation are foreign keys too. So the test builds its
 * own context: the workspace's first project, and one conversation titled "Provider self-test" reused
 * across tests so repeated checks do not litter the workspace.
 */
async function ensureSelfTestRun(env: AppEnv["Bindings"]): Promise<{ runId: string; conversationId: string }> {
  const project = await first<{ id: string }>(env.DB, "SELECT id FROM projects ORDER BY created_at ASC LIMIT 1");
  if (!project) throw ApiError.conflict("no_project", "Create a project before testing an agent.");
  const now = nowIso();
  let conversation = await first<{ id: string }>(
    env.DB,
    "SELECT id FROM conversations WHERE project_id = ? AND title = 'Provider self-test' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1",
    project.id,
  );
  if (!conversation) {
    const conversationId = prefixed("cnv");
    await run(
      env.DB,
      "INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      conversationId,
      project.id,
      "Provider self-test",
      now,
      now,
    );
    conversation = { id: conversationId };
  }
  const runId = prefixed("run");
  await run(
    env.DB,
    `INSERT INTO workflow_runs (id, project_id, conversation_id, message_id, status, mode, provider_mode, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'running', 'auto', ?, ?, ?, ?)`,
    runId,
    project.id,
    conversation.id,
    "",
    String(env.PROVIDER_MODE ?? "live"),
    "self-test-" + runId,
    now,
    now,
  );
  return { runId, conversationId: conversation.id };
}

agentRoutes.post("/agents/:id/test", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM agents WHERE id = ?", id);
  if (!row) throw ApiError.notFound("Agent");
  const agent = toAgent(row);
  let context: { runId: string; conversationId: string };
  try {
    context = await ensureSelfTestRun(env);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ status: "failed", error: message.slice(0, 400) }, 200);
  }
  try {
    const result = await callAgent(env, {
      runId: context.runId,
      agent,
      messages: [
        { role: "system", content: agent.system_prompt },
        { role: "user", content: "Health check: reply in one sentence describing what you do in this workspace." },
      ],
      fixture: { brief: "health check", mode: "single" },
    });
    await run(env.DB, "UPDATE agents SET last_health_status = 'healthy', last_health_at = ? WHERE id = ?", nowIso(), id);
    await run(env.DB, "UPDATE workflow_runs SET status = 'completed', updated_at = ? WHERE id = ?", nowIso(), context.runId);
    return c.json({
      status: "healthy",
      run_id: context.runId,
      provider: result.provider,
      model: result.model,
      latency_ms: result.latencyMs,
      output: result.text.slice(0, 600),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await run(env.DB, "UPDATE agents SET last_health_status = 'failed', last_health_at = ? WHERE id = ?", nowIso(), id);
    await run(env.DB, "UPDATE workflow_runs SET status = 'failed', updated_at = ? WHERE id = ?", nowIso(), context.runId);
    return c.json({ status: "failed", run_id: context.runId, error: message.slice(0, 400) }, 200);
  }
});

agentRoutes.get("/models", async (c) => {
  const freeOnly = c.req.query("free") === "1";
  const provider = c.req.query("provider") ?? undefined;
  const models = await listModels(c.env, { freeOnly, provider });
  return c.json({ models, count: models.length });
});

/**
 * Every endpoint the app can actually call, from every provider, with the roles it serves and where
 * it sits in each chain. The registry page reads this so the models carrying the live path are never
 * invisible just because they did not come from the OpenRouter catalogue sync.
 */
/**
 * Concurrency probe for the shared pool. It holds a real slot in real D1 for a short time so the
 * admission cap can be measured under load instead of argued about. Owner-session only, no provider
 * call, nothing billed.
 */
agentRoutes.post("/dev/pool-probe", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { lane?: string; hold_ms?: number };
  const lane = body.lane === "background" ? "background" : "interactive";
  const holdMs = Math.min(5000, Math.max(0, Number(body.hold_ms ?? 1200)));
  const started = Date.now();
  try {
    const slot = await acquirePoolSlot(c.env, { runId: null, agentRunId: null, lane, waits: 0, holdMs: holdMs + 5000 });
    const acquiredAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, holdMs));
    await releasePoolSlot(c.env, slot);
    return c.json({
      ok: true,
      lane,
      slot: slot.slotNumber,
      lease: slot.leaseId,
      wait_ms: acquiredAt - started,
      acquired_at: acquiredAt,
      released_at: Date.now(),
    });
  } catch (err) {
    const usage = await poolUsage(c.env, lane);
    return c.json(
      {
        ok: false,
        lane,
        code: err instanceof Error && "code" in err ? String((err as { code?: string }).code) : "error",
        message: err instanceof Error ? err.message : String(err),
        leased: usage.leased,
        limit: usage.limit,
        at: Date.now(),
      },
      429,
    );
  }
});

/**
 * Change 2.5 (amended): run the single recovery probe an endpoint is owed after its cooldown.
 * Refused for a provider-wide quota block, a healthy endpoint, or a spent hourly probe budget.
 */
agentRoutes.post("/models/:endpointId/probe", async (c) => {
  const identity = c.get("identity");
  const endpointId = c.req.param("endpointId");
  const result = await probeEndpoint(c.env, endpointId);
  await audit(c.env, "model.probe", identity.email, endpointId, { probed: result.probed, outcome: result.outcome, reason: result.reason });
  return c.json(result);
});

agentRoutes.get("/models/registry", async (c) => {
  const rows = await all<Record<string, unknown>>(
    c.env.DB,
    `SELECT e.endpoint_id, e.provider_id, e.provider_model_id, e.canonical_model_id, e.enabled,
            e.billing_status, e.status, e.health_status, e.input_modalities, e.consecutive_failures,
            e.last_error, cm.display_name, cm.lifecycle_status
       FROM model_endpoints e
       JOIN canonical_models cm ON cm.canonical_model_id = e.canonical_model_id
      ORDER BY e.provider_id ASC, cm.display_name ASC, e.endpoint_id ASC`,
  );
  const routeRows = await all<{ role_key: string; chain: string }>(c.env.DB, "SELECT role_key, chain FROM role_routes");
  const rolesByModel = new Map<string, { role: string; position: number }[]>();
  for (const routeRow of routeRows) {
    let chain: string[] = [];
    try {
      const parsed = JSON.parse(routeRow.chain) as unknown;
      if (Array.isArray(parsed)) chain = parsed.map(String);
    } catch {
      chain = [];
    }
    chain.forEach((canonicalId, index) => {
      const list = rolesByModel.get(canonicalId) ?? [];
      list.push({ role: routeRow.role_key, position: index });
      rolesByModel.set(canonicalId, list);
    });
  }
  const endpoints = rows.map((row) => {
    const canonicalId = String(row.canonical_model_id);
    const roles = (rolesByModel.get(canonicalId) ?? []).sort((a, b) => a.position - b.position);
    const lifecycle = String(row.lifecycle_status ?? "");
    const enabled = Number(row.enabled) === 1;
    const paused = String(row.status ?? "") === "degraded_paused";
    let classification: "primary" | "backup" | "conditional" | "disabled" | "retired" | "paused" = "conditional";
    if (lifecycle === "RETIRED") classification = "retired";
    else if (paused) classification = "paused";
    else if (!enabled) classification = "disabled";
    else if (!roles.length) classification = "conditional";
    else if (roles.some((r) => r.position === 0)) classification = "primary";
    else classification = "backup";
    let modalities: string[] = ["text"];
    try {
      const parsed = JSON.parse(String(row.input_modalities ?? "[]")) as unknown;
      if (Array.isArray(parsed)) modalities = parsed.map(String);
    } catch {
      modalities = ["text"];
    }
    return {
      endpoint_id: String(row.endpoint_id),
      provider: String(row.provider_id),
      model_id: String(row.provider_model_id),
      canonical_model_id: canonicalId,
      display_name: String(row.display_name ?? canonicalId),
      enabled,
      billing_status: String(row.billing_status ?? ""),
      status: String(row.status ?? ""),
      health: String(row.health_status ?? ""),
      consecutive_failures: Number(row.consecutive_failures ?? 0),
      last_error: row.last_error ? String(row.last_error) : null,
      input_modalities: modalities,
      lifecycle_status: lifecycle,
      roles,
      classification,
    };
  });
  const providers = Array.from(new Set(endpoints.map((e) => e.provider))).sort();
  return c.json({
    endpoints,
    providers: providers.map((provider) => ({ provider, endpoints: endpoints.filter((e) => e.provider === provider) })),
    counts: {
      total: endpoints.length,
      primary: endpoints.filter((e) => e.classification === "primary").length,
      backup: endpoints.filter((e) => e.classification === "backup").length,
      conditional: endpoints.filter((e) => e.classification === "conditional").length,
      disabled: endpoints.filter((e) => e.classification === "disabled").length,
      paused: endpoints.filter((e) => e.classification === "paused").length,
      retired: endpoints.filter((e) => e.classification === "retired").length,
    },
  });
});

agentRoutes.post("/models/sync", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = await c.req.json().catch(() => ({}));
  const provider = String((body as { provider?: string }).provider ?? "openrouter");
  const result = await syncModels(env, provider);
  await audit(env, "models.synced", identity.email, provider, result as unknown as Record<string, unknown>);
  return c.json(result);
});

agentRoutes.post("/models/test", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = modelTestSchema.parse(await c.req.json());
  const row = await first<Record<string, unknown>>(
    env.DB,
    "SELECT provider FROM model_profiles WHERE model_id = ? LIMIT 1",
    body.model_id,
  );
  if (!row) throw ApiError.notFound("Model");
  const results = await testCapabilities(env, String(row.provider), body.model_id, body.capabilities as CapabilityName[]);
  await audit(env, "model.tested", identity.email, body.model_id, { capabilities: body.capabilities });
  return c.json({ model_id: body.model_id, results });
});

agentRoutes.get("/models/checks", async (c) => {
  const provider = c.req.query("provider") ?? "openrouter";
  const modelId = c.req.query("model_id");
  if (!modelId) throw new ApiError("missing_model", "model_id query parameter is required", 400);
  return c.json({ checks: await capabilityHistory(c.env, provider, modelId) });
});

agentRoutes.get("/models/policy", async (c) => {
  const env = c.env;
  const settings = hydrogenSettings(env);
  const used = await hydrogenUsageToday(env);
  const providers = await usageSnapshot(env);
  return c.json({
    free_only: FREE_ONLY_POLICY,
    hydrogen: {
      enabled: settings.enabled,
      max_calls_per_run: settings.maxCallsPerRun,
      hard_max: HYDROGEN_HARD_MAX,
      used_last_24h: used,
      quota_note:
        "Gemini free-tier limits are project specific and not published as a universal number. Read them in AI Studio; this app tracks its own calls and never assumes a daily figure.",
      quota_known: false,
    },
    production: (env.ENVIRONMENT ?? "development") === "production",
    limits: PROVIDER_LIMITS,
    providers,
  });
});

agentRoutes.patch("/models/policy", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = modelPolicyPatchSchema.parse(await c.req.json());
  const row = await first<Record<string, unknown>>(
    env.DB,
    "SELECT id FROM model_profiles WHERE provider = ? AND model_id = ?",
    body.provider,
    body.model_id,
  );
  if (!row) throw ApiError.notFound("Model");
  if (body.enabled !== undefined) {
    await run(env.DB, "UPDATE model_profiles SET enabled = ? WHERE provider = ? AND model_id = ?", body.enabled ? 1 : 0, body.provider, body.model_id);
  }
  if (body.access_class !== undefined) {
    await run(env.DB, "UPDATE model_profiles SET access_class = ? WHERE provider = ? AND model_id = ?", body.access_class, body.provider, body.model_id);
  }
  if (body.commercial_status !== undefined) {
    await run(env.DB, "UPDATE model_profiles SET commercial_status = ? WHERE provider = ? AND model_id = ?", body.commercial_status, body.provider, body.model_id);
  }
  await audit(env, "model.policy_changed", identity.email, body.provider + "/" + body.model_id, {
    enabled: body.enabled ?? null,
    access_class: body.access_class ?? null,
    commercial_status: body.commercial_status ?? null,
  });
  const updated = await first<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM model_profiles WHERE provider = ? AND model_id = ?",
    body.provider,
    body.model_id,
  );
  return c.json({ model: updated ? toModelProfile(updated) : null });
});

agentRoutes.get("/usage", async (c) => {
  const env = c.env;
  const providers = await usageSnapshot(env);
  const recent = await recentUsage(env, 60);
  return c.json({ providers, recent, limits: PROVIDER_LIMITS });
});

/**
 * Phase 4.2: attempt-level accounting, filtered. Totals come from provider_attempts only.
 */
agentRoutes.get("/accounting/summary", async (c) => {
  const env = c.env;
  const since = c.req.query("since") ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
  const filters: { provider?: string; model?: string; status?: string; source?: string } = {
    provider: c.req.query("provider") ?? undefined,
    model: c.req.query("model") ?? undefined,
    status: c.req.query("status") ?? undefined,
    source: c.req.query("source") ?? undefined,
  };
  const where = ["created_at >= ?"];
  const params: unknown[] = [since];
  if (filters.provider) {
    where.push("provider = ?");
    params.push(filters.provider);
  }
  if (filters.model) {
    where.push("model_id = ?");
    params.push(filters.model);
  }
  if (filters.status) {
    where.push("status = ?");
    params.push(filters.status);
  }
  if (filters.source === "unknown") {
    // "unknown" means the provider never reported usage, which is stored as an empty source.
    where.push("coalesce(usage_source, '') = ''");
  } else if (filters.source) {
    where.push("coalesce(usage_source, '') = ?");
    params.push(filters.source);
  }
  const rows = await all<{ status: string; usage_source: string | null; n: number; prompt: number; completion: number }>(
    env.DB,
    `SELECT status, usage_source, COUNT(*) AS n,
            COALESCE(SUM(tokens_prompt), 0) AS prompt, COALESCE(SUM(tokens_completion), 0) AS completion
       FROM provider_attempts WHERE ${where.join(" AND ")}
      GROUP BY status, usage_source`,
    ...params,
  );
  return c.json({
    source: "provider_attempts",
    note: ACCOUNTING_NOTE,
    since,
    filters,
    totals: summarizeAttempts(rows),
    rows,
  });
});

/**
 * Phase 4.1: the provider pools as the page must show them - account level, current window only,
 * with an honest state per pool and no fabricated remaining number when the cap is unknown.
 */
agentRoutes.get("/quota/pools", async (c) => {
  const env = c.env;
  const now = new Date();
  const rows = await all<Record<string, unknown>>(
    env.DB,
    "SELECT provider, metric, window, window_key, used, reserved, cap, updated_at FROM quota_buckets ORDER BY provider, metric, window",
  );
  const blocked = await blockedProviders(env);
  const pools = rows
    .filter((row) => String(row.window_key) === windowKeyFor(String(row.window) as QuotaWindow, now))
    .map((row) => {
      const used = Number(row.used ?? 0);
      const reserved = Number(row.reserved ?? 0);
      const cap = row.cap === null || row.cap === undefined ? null : Number(row.cap);
      const spec = (PROVIDER_POOLS[String(row.provider)] ?? []).find(
        (pool) => pool.metric === row.metric && pool.window === row.window,
      );
      // The card has to be able to say both numbers: what is left for ordinary work (the soft stop)
      // and what is left at all (the hard cap that only critical work may reach.
      const hardCap = spec ? (spec.cap ?? null) : cap;
      const consumed = used + reserved;
      let state: "available" | "near_limit" | "exhausted" | "unknown" = "unknown";
      if (cap === null) state = "unknown";
      else if (consumed >= cap) state = "exhausted";
      else if (consumed >= cap * 0.85) state = "near_limit";
      else state = "available";
      return {
        provider: String(row.provider),
        metric: String(row.metric),
        window: String(row.window),
        window_key: String(row.window_key),
        used,
        reserved,
        cap,
        remaining: cap === null ? null : Math.max(0, cap - consumed),
        hard_cap: hardCap,
        remaining_hard: hardCap === null ? null : Math.max(0, hardCap - consumed),
        state,
        provider_blocked: blocked.get(String(row.provider)) ?? null,
        updated_at: row.updated_at ?? null,
        note: (PROVIDER_POOLS[String(row.provider)] ?? []).find(
          (pool) => pool.metric === row.metric && pool.window === row.window,
        )?.note,
      };
    });
  return c.json({
    pools,
    blocked: [...blocked.entries()].map(([provider, reason]) => ({ provider, reason })),
    source: "quota_buckets, seeded from provider_attempts",
    note: "These are this application's own consumption against internal safety caps, not the provider's meter.",
    generated_at: now.toISOString(),
  });
});

agentRoutes.get("/providers/health", async (c) => {
  const env = c.env;
  const providers = await all(env.DB, "SELECT * FROM providers ORDER BY id ASC");
  const history = await all(
    env.DB,
    "SELECT provider, status, latency_ms, message, checked_at FROM provider_health ORDER BY checked_at DESC LIMIT 20",
  );
  return c.json({
    providers,
    history,
    configured: {
      openrouter: Boolean(env.OPENROUTER_API_KEY),
      gemini: Boolean(env.GEMINI_API_KEY),
      tavily: Boolean(env.TAVILY_API_KEY),
    },
    provider_mode: env.PROVIDER_MODE ?? "mock",
  });
});
