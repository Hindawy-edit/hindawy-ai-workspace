import type { Env } from "./env";
import type { AgentEvent, EventType } from "../shared/types";
import { nowIso, prefixed } from "./lib/ids";
import { run } from "./db";

export interface EmitInput {
  runId: string;
  conversationId: string;
  type: EventType;
  agentId?: string | null;
  taskId?: string | null;
  payload?: Record<string, unknown>;
}

/**
 * Persists an event with a per-run monotonic sequence id, then pushes it to the
 * conversation Durable Object. Broadcast failures never break a run.
 */
export async function emitEvent(env: Env, input: EmitInput): Promise<AgentEvent> {
  const ts = nowIso();
  const updated = await env.DB.prepare(
    "UPDATE workflow_runs SET event_seq = event_seq + 1, updated_at = ? WHERE id = ? RETURNING event_seq",
  )
    .bind(ts, input.runId)
    .first<{ event_seq: number }>();

  const sequence = updated?.event_seq ?? 1;
  const event: AgentEvent = {
    event_id: prefixed("evt"),
    sequence_id: sequence,
    run_id: input.runId,
    conversation_id: input.conversationId,
    ts,
    agent_id: input.agentId ?? null,
    task_id: input.taskId ?? null,
    type: input.type,
    payload: input.payload ?? {},
  };

  await run(
    env.DB,
    `INSERT INTO agent_events (event_id, run_id, conversation_id, sequence_id, type, agent_id, task_id, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    event.event_id,
    event.run_id,
    event.conversation_id,
    event.sequence_id,
    event.type,
    event.agent_id,
    event.task_id,
    JSON.stringify(event.payload),
    ts,
  );

  await broadcast(env, input.conversationId, event);
  return event;
}

export async function broadcast(env: Env, conversationId: string, event: AgentEvent): Promise<void> {
  try {
    const stub = env.RUN_ROOM.get(env.RUN_ROOM.idFromName(conversationId));
    await stub.fetch("https://run-room.internal/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    });
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", msg: "broadcast_failed", conversationId, err: String(err) }));
  }
}

export async function listEvents(env: Env, runId: string, after: number, limit = 500): Promise<AgentEvent[]> {
  const rows = await env.DB.prepare(
    `SELECT event_id, run_id, conversation_id, sequence_id, type, agent_id, task_id, payload, created_at
     FROM agent_events WHERE run_id = ? AND sequence_id > ? ORDER BY sequence_id ASC LIMIT ?`,
  )
    .bind(runId, after, limit)
    .all<Record<string, unknown>>();
  return (rows.results ?? []).map((r) => ({
    event_id: String(r.event_id),
    sequence_id: Number(r.sequence_id),
    run_id: String(r.run_id),
    conversation_id: String(r.conversation_id),
    ts: String(r.created_at),
    agent_id: (r.agent_id as string) ?? null,
    task_id: (r.task_id as string) ?? null,
    type: r.type as EventType,
    payload: JSON.parse(String(r.payload ?? "{}")) as Record<string, unknown>,
  }));
}

export async function audit(
  env: Env,
  action: string,
  actor: string,
  target: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  try {
    await run(
      env.DB,
      "INSERT INTO audit_events (id, actor, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      prefixed("aud"),
      actor,
      action,
      target,
      JSON.stringify(detail),
      nowIso(),
    );
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", msg: "audit_write_failed", action, err: String(err) }));
  }
}
