import { Hono } from "hono";
import type { AppEnv } from "../env";
import { all, first, parseJson, run } from "../db";
import { ApiError } from "../lib/errors";
import { nowIso, prefixed } from "../lib/ids";
import { createConversationSchema, createProjectSchema, patchProjectSchema, sendMessageSchema } from "../../shared/schemas";
import { audit, emitEvent } from "../events";
import { runPipeline } from "../agents/pipeline";
import { isMockMode } from "../providers";

const DEFAULT_WORKSPACE = "ws_default";

export const projectRoutes = new Hono<AppEnv>();

projectRoutes.get("/projects", async (c) => {
  const env = c.env;
  const rows = await all(
    env.DB,
    "SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100",
  );
  return c.json({ projects: rows });
});

projectRoutes.post("/projects", async (c) => {
  const env = c.env;
  const body = createProjectSchema.parse(await c.req.json());
  const id = prefixed("prj");
  const now = nowIso();
  await run(
    env.DB,
    "INSERT INTO projects (id, workspace_id, name, description, status, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 0, ?, ?)",
    id,
    DEFAULT_WORKSPACE,
    body.name,
    body.description ?? "",
    now,
    now,
  );
  await audit(env, "project.created", c.get("identity").email, id, { name: body.name });
  const row = await first(env.DB, "SELECT * FROM projects WHERE id = ?", id);
  return c.json({ project: row }, 201);
});

projectRoutes.patch("/projects/:id", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const body = patchProjectSchema.parse(await c.req.json());
  const existing = await first<Record<string, unknown>>(env.DB, "SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL", id);
  if (!existing) throw ApiError.notFound("Project");
  await run(
    env.DB,
    "UPDATE projects SET name = ?, description = ?, status = ?, updated_at = ? WHERE id = ?",
    body.name ?? existing.name,
    body.description ?? existing.description,
    body.status ?? existing.status,
    nowIso(),
    id,
  );
  await audit(env, "project.updated", c.get("identity").email, id, body);
  return c.json({ project: await first(env.DB, "SELECT * FROM projects WHERE id = ?", id) });
});

projectRoutes.get("/projects/:id", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const project = await first(env.DB, "SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL", id);
  if (!project) throw ApiError.notFound("Project");
  const conversations = await all(env.DB, "SELECT * FROM conversations WHERE project_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 50", id);
  const references = await all(env.DB, "SELECT * FROM visual_references WHERE project_id = ? ORDER BY created_at DESC LIMIT 24", id);
  const sources = await all(env.DB, "SELECT * FROM research_sources WHERE project_id = ? ORDER BY created_at DESC LIMIT 24", id);
  return c.json({ project, conversations, references, sources });
});

projectRoutes.get("/conversations", async (c) => {
  const env = c.env;
  const projectId = c.req.query("project_id");
  const rows = projectId
    ? await all(env.DB, "SELECT * FROM conversations WHERE project_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100", projectId)
    : await all(env.DB, "SELECT * FROM conversations WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100");
  return c.json({ conversations: rows });
});

projectRoutes.post("/conversations", async (c) => {
  const env = c.env;
  const body = createConversationSchema.parse(await c.req.json());
  const project = await first(env.DB, "SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL", body.project_id);
  if (!project) throw ApiError.notFound("Project");
  const id = prefixed("cnv");
  const now = nowIso();
  await run(
    env.DB,
    "INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    id,
    body.project_id,
    body.title ?? "New conversation",
    now,
    now,
  );
  return c.json({ conversation: await first(env.DB, "SELECT * FROM conversations WHERE id = ?", id) }, 201);
});

projectRoutes.get("/conversations/:id", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const conversation = await first(env.DB, "SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL", id);
  if (!conversation) throw ApiError.notFound("Conversation");
  const messages = await all(
    env.DB,
    "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 200",
    id,
  );
  // A sent message always shows what it carried: the attachment rows are read back with the
  // message, so a reload shows the same files the send did.
  const attachmentRows = await all<Record<string, unknown>>(
    env.DB,
    `SELECT a.id, a.message_id, a.filename, a.mime_type, a.byte_size, a.kind, a.status, a.created_at
       FROM attachments a JOIN messages m ON m.id = a.message_id
      WHERE m.conversation_id = ?
      ORDER BY a.created_at ASC`,
    id,
  );
  const attachmentsByMessage = new Map<string, Record<string, unknown>[]>();
  for (const row of attachmentRows) {
    const key = String(row.message_id ?? "");
    if (!key) continue;
    const list = attachmentsByMessage.get(key) ?? [];
    list.push({
      id: row.id,
      filename: row.filename,
      mime_type: row.mime_type,
      byte_size: Number(row.byte_size ?? 0),
      kind: row.kind,
      status: row.status,
      created_at: row.created_at,
      url: "/api/files/" + String(row.id),
    });
    attachmentsByMessage.set(key, list);
  }
  const runs = await all(
    env.DB,
    "SELECT * FROM workflow_runs WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 20",
    id,
  );
  const tasks = await all(
    env.DB,
    "SELECT * FROM tasks WHERE run_id IN (SELECT id FROM workflow_runs WHERE conversation_id = ?) ORDER BY created_at ASC LIMIT 200",
    id,
  );
  // Each agent run carries the model the role is bound to as well as the one that answered, so a
  // call that failed over to another free provider is visible instead of looking like the bound
  // model produced it.
  const agentRuns = await all(
    env.DB,
    `SELECT ar.id, ar.run_id, ar.task_id, ar.agent_id, ar.agent_name, ar.model_id, ar.provider,
            ar.status, ar.output, ar.citations, ar.latency_ms, ar.started_at, ar.finished_at,
            (SELECT cm.display_name FROM agents a JOIN canonical_models cm ON cm.canonical_model_id = a.canonical_model_id WHERE a.id = ar.agent_id) AS bound_model_name,
            (SELECT me.provider_model_id FROM agents a JOIN model_endpoints me ON me.canonical_model_id = a.canonical_model_id AND me.enabled = 1 WHERE a.id = ar.agent_id ORDER BY me.priority ASC LIMIT 1) AS bound_model_id
       FROM agent_runs ar
      WHERE ar.run_id IN (SELECT id FROM workflow_runs WHERE conversation_id = ?)
      ORDER BY ar.started_at ASC LIMIT 200`,
    id,
  );
  const sources = await all(
    env.DB,
    "SELECT * FROM research_sources WHERE run_id IN (SELECT id FROM workflow_runs WHERE conversation_id = ?) ORDER BY created_at ASC LIMIT 100",
    id,
  );
  return c.json({
    conversation,
    messages: messages.map((m: Record<string, unknown>) => ({
      ...m,
      content: String(m.content),
      attachments: attachmentsByMessage.get(String(m.id)) ?? [],
    })),
    runs: runs.map((r: Record<string, unknown>) => ({ ...r, plan: parseJson(r.plan, null) })),
    tasks: tasks.map((t: Record<string, unknown>) => ({ ...t, depends_on: parseJson(t.depends_on, []) })),
    agent_runs: agentRuns.map((a: Record<string, unknown>) => ({
      ...a,
      citations: parseJson(a.citations, []),
      is_fallback: Boolean(a.bound_model_id) && String(a.bound_model_id) !== String(a.model_id),
    })),
    sources,
  });
});

projectRoutes.post("/messages", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = sendMessageSchema.parse(await c.req.json());

  const conversation = await first<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL",
    body.conversation_id,
  );
  if (!conversation) throw ApiError.notFound("Conversation");

  const existing = await first<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM workflow_runs WHERE conversation_id = ? AND idempotency_key = ?",
    body.conversation_id,
    body.idempotency_key,
  );
  if (existing) {
    return c.json(
      { run_id: existing.id, message_id: existing.message_id, status: existing.status, idempotent_replay: true },
      202,
    );
  }

  // A message sent while a run is active is parked, not rejected: it starts as soon as the
  // conversation is free. A run that stopped writing for longer than the stale window is
  // cleared instead of blocking the conversation forever.
  const STALE_RUN_MS = 10 * 60 * 1000;
  const active = await first<{ id: string; status: string; updated_at: string }>(
    env.DB,
    "SELECT id, status, updated_at FROM workflow_runs WHERE conversation_id = ? AND status IN ('queued','planning','running','reviewing','revision') ORDER BY created_at DESC LIMIT 1",
    body.conversation_id,
  );
  let parked = false;
  if (active) {
    const age = Date.now() - Date.parse(active.updated_at ?? "");
    if (Number.isFinite(age) && age > STALE_RUN_MS) {
      await run(
        env.DB,
        "UPDATE workflow_runs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
        "stale run cleared automatically: no update for " + Math.round(age / 1000) + "s",
        nowIso(),
        active.id,
      );
      await audit(env, "run.stale_cleared", identity.email, active.id, { age_ms: age, status: active.status });
    } else {
      parked = true;
    }
  }

  const recent = await first<{ c: number }>(
    env.DB,
    "SELECT COUNT(*) AS c FROM workflow_runs WHERE conversation_id = ? AND created_at > ?",
    body.conversation_id,
    new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  );
  if ((recent?.c ?? 0) >= 30) {
    throw ApiError.quota("Run rate limit for this conversation reached (30 per hour).");
  }

  const messageId = prefixed("msg");
  const runId = prefixed("run");
  const now = nowIso();
  const providerMode = isMockMode(env) ? "mock" : "live";

  await run(
    env.DB,
    "INSERT INTO messages (id, conversation_id, run_id, role, agent_id, content, status, provider_mode, created_at) VALUES (?, ?, ?, 'user', NULL, ?, 'complete', ?, ?)",
    messageId,
    body.conversation_id,
    runId,
    body.text,
    providerMode,
    now,
  );

  await run(
    env.DB,
    "INSERT INTO workflow_runs (id, project_id, conversation_id, message_id, status, mode, provider_mode, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    runId,
    String(conversation.project_id),
    body.conversation_id,
    messageId,
    parked ? "waiting" : "queued",
    body.mode,
    providerMode,
    body.idempotency_key,
    now,
    now,
  );

  for (const attachment of body.attachments) {
    await run(
      env.DB,
      "UPDATE attachments SET message_id = ?, conversation_id = ? WHERE id = ? AND project_id = ?",
      messageId,
      body.conversation_id,
      attachment.id,
      conversation.project_id,
    );
  }

  await audit(env, "run.agents_selected", identity.email, runId, { agent_ids: body.agent_ids });
  await audit(env, "message.sent", identity.email, messageId, { run_id: runId, mode: body.mode });
  await emitEvent(env, {
    runId,
    conversationId: body.conversation_id,
    type: "run.created",
    payload: { mode: body.mode, provider_mode: providerMode, message_id: messageId },
  });

  if (parked) {
    // The queued run is started by the run that is finishing (see dispatchNextWaitingRun).
    return c.json({ run_id: runId, message_id: messageId, status: "waiting", queued: true, provider_mode: providerMode }, 202);
  }

  const orchestrator = env.ORCHESTRATOR ?? (env.ENVIRONMENT === "production" ? "workflow" : "inline");
  if (orchestrator === "workflow") {
    try {
      await env.RUN_WORKFLOW.create({ id: "run-" + runId.toLowerCase(), params: { runId } });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await audit(env, "workflow.trigger_failed", identity.email, runId, { message: message.slice(0, 200) });
      c.executionCtx.waitUntil(runPipeline(env, runId));
    }
  } else {
    c.executionCtx.waitUntil(runPipeline(env, runId));
  }

  return c.json({ run_id: runId, message_id: messageId, status: "queued", provider_mode: providerMode }, 202);
});
