import { Hono } from "hono";
import type { AppEnv } from "../env";
import { all, first, parseJson, run } from "../db";
import { ApiError } from "../lib/errors";
import { nowIso, prefixed } from "../lib/ids";
import { audit, emitEvent, listEvents } from "../events";
import { runPipeline } from "../agents/pipeline";
import { setRunStatus } from "../agents/context";
import { dispatchNextWaitingRun } from "../agents/deliver";
import { buildUsageNotice } from "../usage_notice";

const ACTIVE = ["queued", "planning", "running", "reviewing", "revision"];

export const runRoutes = new Hono<AppEnv>();

runRoutes.get("/runs", async (c) => {
  const env = c.env;
  const projectId = c.req.query("project_id");
  const rows = projectId
    ? await all(env.DB, "SELECT * FROM workflow_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50", projectId)
    : await all(env.DB, "SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT 50");
  return c.json({ runs: rows.map((r: Record<string, unknown>) => ({ ...r, plan: parseJson(r.plan, null) })) });
});

runRoutes.get("/runs/:id", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const runRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM workflow_runs WHERE id = ?", id);
  if (!runRow) throw ApiError.notFound("Run");
  const tasks = await all(env.DB, "SELECT * FROM tasks WHERE run_id = ? ORDER BY created_at ASC", id);
  const agentRuns = await all(env.DB, "SELECT * FROM agent_runs WHERE run_id = ? ORDER BY started_at ASC", id);
  const sources = await all(env.DB, "SELECT * FROM research_sources WHERE run_id = ? ORDER BY created_at ASC", id);
  return c.json({
    run: { ...runRow, plan: parseJson(runRow.plan, null) },
    tasks: tasks.map((t: Record<string, unknown>) => ({ ...t, depends_on: parseJson(t.depends_on, []) })),
    agent_runs: agentRuns.map((a: Record<string, unknown>) => ({
      ...a,
      citations: parseJson(a.citations, []),
      structured: parseJson(a.structured, null),
    })),
    sources,
  });
});

/**
 * Phase 4.3: the provider attempt timeline for one run.
 *
 * Every attempt appears once, with the endpoint and model that actually answered, so a fallback is
 * never shown as if the configured primary had answered. Raw prompts and provider responses are not
 * returned here.
 */
runRoutes.get("/runs/:id/attempts", async (c) => {
  const runId = c.req.param("id");
  const rows = await all<Record<string, unknown>>(
    c.env.DB,
    `SELECT p.attempt_id, p.attempt_number, p.agent_id, p.provider, p.model_id, p.endpoint_id, p.status,
            p.http_status, p.latency_ms, p.tokens_prompt, p.tokens_completion, p.usage_source,
            p.failover_reason, p.error_class, p.created_at, a.name AS agent_name, a.role AS agent_role
       FROM provider_attempts p LEFT JOIN agents a ON a.id = p.agent_id
      WHERE p.run_id = ? ORDER BY p.created_at ASC, p.attempt_number ASC`,
    runId,
  );
  return c.json({
    run_id: runId,
    source: "provider_attempts",
    attempts: rows.map((row) => ({
      attempt_id: row.attempt_id,
      attempt_number: row.attempt_number,
      agent: row.agent_name ?? row.agent_id,
      agent_role: row.agent_role ?? null,
      provider: row.provider,
      model: row.model_id,
      endpoint_id: row.endpoint_id ?? null,
      status: row.status,
      http_status: row.http_status ?? null,
      latency_ms: row.latency_ms ?? null,
      prompt_tokens: row.tokens_prompt ?? 0,
      completion_tokens: row.tokens_completion ?? 0,
      usage_source: row.usage_source ?? "",
      failover_reason: row.failover_reason ?? "",
      error_class: row.error_class ?? "",
      created_at: row.created_at,
    })),
  });
});

/**
 * Phase 4.4: the structured reason behind a route change or a stop, so the UI can say which provider
 * ran out and where the work continued, in Arabic and in English, instead of one generic error.
 */
runRoutes.get("/runs/:id/usage-notice", async (c) => {
  const env = c.env;
  const runId = c.req.param("id");
  const rows = await all<{
    attempt_number: number;
    provider: string;
    model_id: string;
    status: string;
    error_class: string | null;
    failover_reason: string | null;
  }>(
    env.DB,
    `SELECT attempt_number, provider, model_id, status, error_class, failover_reason
       FROM provider_attempts WHERE run_id = ? ORDER BY created_at ASC, attempt_number ASC`,
    runId,
  );
  const completedRow = await first<{ n: number }>(
    env.DB,
    "SELECT count(*) AS n FROM tasks WHERE run_id = ? AND status = 'completed'",
    runId,
  );
  const notice = buildUsageNotice(
    rows.map((row) => ({
      attempt_number: Number(row.attempt_number ?? 0),
      provider: String(row.provider ?? ""),
      model: String(row.model_id ?? ""),
      status: String(row.status ?? ""),
      error_class: row.error_class,
      failover_reason: row.failover_reason,
    })),
    { completedTasks: Number(completedRow?.n ?? 0) },
  );
  return c.json({ run_id: runId, source: "provider_attempts", ...notice });
});

runRoutes.get("/runs/:id/events", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const after = Number(c.req.query("after") ?? "0");
  const events = await listEvents(env, id, Number.isFinite(after) ? after : 0);
  return c.json({ events, count: events.length });
});

runRoutes.post("/runs/:id/cancel", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const id = c.req.param("id");
  const runRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM workflow_runs WHERE id = ?", id);
  if (!runRow) throw ApiError.notFound("Run");
  if (!ACTIVE.includes(String(runRow.status))) {
    throw ApiError.conflict("not_cancellable", "This run already finished with status " + String(runRow.status));
  }
  await setRunStatus(env, id, "cancelled");
  await run(env.DB, "UPDATE tasks SET status = 'skipped', updated_at = ? WHERE run_id = ? AND status IN ('queued','running')", nowIso(), id);
  await emitEvent(env, {
    runId: id,
    conversationId: String(runRow.conversation_id),
    type: "run.cancelled",
    payload: { cancelled_by: identity.email },
  });
  await audit(env, "run.cancelled", identity.email, id);
  const next = await dispatchNextWaitingRun(env, String(runRow.conversation_id));
  return c.json({ run_id: id, status: "cancelled", next_run_id: next });
});

runRoutes.post("/runs/:id/retry", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const id = c.req.param("id");
  const runRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM workflow_runs WHERE id = ?", id);
  if (!runRow) throw ApiError.notFound("Run");
  if (ACTIVE.includes(String(runRow.status))) {
    throw ApiError.conflict("run_in_progress", "Cancel the running run before retrying it.");
  }

  const newRunId = prefixed("run");
  const now = nowIso();
  await run(
    env.DB,
    "INSERT INTO workflow_runs (id, project_id, conversation_id, message_id, status, mode, provider_mode, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)",
    newRunId,
    runRow.project_id,
    runRow.conversation_id,
    runRow.message_id,
    runRow.mode,
    runRow.provider_mode,
    "retry-" + newRunId,
    now,
    now,
  );
  await audit(env, "run.retried", identity.email, newRunId, { previous_run: id });
  await emitEvent(env, {
    runId: newRunId,
    conversationId: String(runRow.conversation_id),
    type: "run.created",
    payload: { mode: runRow.mode, provider_mode: runRow.provider_mode, retry_of: id },
  });

  const orchestrator = env.ORCHESTRATOR ?? (env.ENVIRONMENT === "production" ? "workflow" : "inline");
  if (orchestrator === "workflow") {
    try {
      await env.RUN_WORKFLOW.create({ id: "run-" + newRunId.toLowerCase(), params: { runId: newRunId } });
    } catch {
      c.executionCtx.waitUntil(runPipeline(env, newRunId));
    }
  } else {
    c.executionCtx.waitUntil(runPipeline(env, newRunId));
  }
  return c.json({ run_id: newRunId, status: "queued" }, 202);
});
