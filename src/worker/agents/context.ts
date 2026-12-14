import type { Env } from "../env";
import type { AgentRecord, Attachment, ExecutionMode, RunPlan, RunStatus } from "../../shared/types";
import { first, parseJson, parseJsonArray } from "../db";
import { ApiError } from "../lib/errors";

export interface RunContext {
  run: {
    id: string;
    project_id: string;
    conversation_id: string;
    message_id: string;
    status: RunStatus;
    mode: ExecutionMode;
    provider_mode: string;
    plan: RunPlan | null;
    provider_calls: number;
    idempotency_key: string;
    created_at: string;
  };
  message: { id: string; content: string; role: string; created_at: string };
  project: { id: string; name: string; description: string };
  conversation: { id: string; title: string };
  attachments: Attachment[];
  agents: AgentRecord[];
}

export function toAgent(r: Record<string, unknown>): AgentRecord {
  return {
    id: String(r.id),
    slug: String(r.slug),
    name: String(r.name),
    role: String(r.role),
    description: String(r.description ?? ""),
    enabled: Number(r.enabled ?? 1),
    provider: String(r.provider ?? "openrouter"),
    model_id: String(r.model_id ?? ""),
    fallback_models: parseJsonArray(r.fallback_models),
    system_prompt: String(r.system_prompt ?? ""),
    tools: parseJsonArray(r.tools),
    input_modalities: parseJsonArray(r.input_modalities),
    output_contract: String(r.output_contract ?? "markdown"),
    canonical_model_id: String(r.canonical_model_id ?? ""),
    temperature: Number(r.temperature ?? 0.4),
    max_output_tokens: Number(r.max_output_tokens ?? 1500),
    timeout_ms: Number(r.timeout_ms ?? 90000),
    retries: Number(r.retries ?? 1),
    max_parallel: Number(r.max_parallel ?? 2),
    daily_request_budget: Number(r.daily_request_budget ?? 40),
    version: Number(r.version ?? 1),
    last_health_status: (r.last_health_status as string) ?? null,
    last_health_at: (r.last_health_at as string) ?? null,
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? ""),
  };
}

export async function loadAgents(env: Env, ids?: string[]): Promise<AgentRecord[]> {
  if (ids && ids.length) {
    const placeholders = ids.map(() => "?").join(",");
    const rows = await env.DB.prepare("SELECT * FROM agents WHERE id IN (" + placeholders + ")").bind(...ids).all<Record<string, unknown>>();
    return (rows.results ?? []).map(toAgent);
  }
  const rows = await env.DB.prepare("SELECT * FROM agents ORDER BY created_at ASC").all<Record<string, unknown>>();
  return (rows.results ?? []).map(toAgent);
}

export async function loadRun(env: Env, runId: string): Promise<RunContext> {
  const runRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM workflow_runs WHERE id = ?", runId);
  if (!runRow) throw ApiError.notFound("Run");
  const messageRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM messages WHERE id = ?", String(runRow.message_id));
  if (!messageRow) throw ApiError.notFound("Message");
  const projectRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM projects WHERE id = ?", String(runRow.project_id));
  if (!projectRow) throw ApiError.notFound("Project");
  const conversationRow = await first<Record<string, unknown>>(env.DB, "SELECT * FROM conversations WHERE id = ?", String(runRow.conversation_id));
  if (!conversationRow) throw ApiError.notFound("Conversation");

  const attachmentRows = await env.DB.prepare(
    "SELECT * FROM attachments WHERE conversation_id = ? AND status = 'ready' ORDER BY created_at ASC LIMIT 12",
  )
    .bind(String(runRow.conversation_id))
    .all<Record<string, unknown>>();

  return {
    run: {
      id: String(runRow.id),
      project_id: String(runRow.project_id),
      conversation_id: String(runRow.conversation_id),
      message_id: String(runRow.message_id),
      status: String(runRow.status) as RunStatus,
      mode: String(runRow.mode) as ExecutionMode,
      provider_mode: String(runRow.provider_mode),
      plan: parseJson<RunPlan | null>(runRow.plan, null),
      provider_calls: Number(runRow.provider_calls ?? 0),
      idempotency_key: String(runRow.idempotency_key),
      created_at: String(runRow.created_at),
    },
    message: {
      id: String(messageRow.id),
      content: String(messageRow.content),
      role: String(messageRow.role),
      created_at: String(messageRow.created_at),
    },
    project: {
      id: String(projectRow.id),
      name: String(projectRow.name),
      description: String(projectRow.description ?? ""),
    },
    conversation: { id: String(conversationRow.id), title: String(conversationRow.title) },
    attachments: (attachmentRows.results ?? []).map((a) => ({
      id: String(a.id),
      project_id: String(a.project_id),
      filename: String(a.filename),
      mime_type: String(a.mime_type),
      byte_size: Number(a.byte_size ?? 0),
      kind: String(a.kind) as Attachment["kind"],
      status: String(a.status) as Attachment["status"],
      created_at: String(a.created_at),
    })),
    agents: await loadAgents(env),
  };
}

export async function setRunStatus(env: Env, runId: string, status: RunStatus, error: string | null = null): Promise<void> {
  const now = new Date().toISOString();
  const finished = ["completed", "partial", "failed", "cancelled"].includes(status);
  await env.DB.prepare(
    "UPDATE workflow_runs SET status = ?, error = ?, updated_at = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?",
  )
    .bind(status, error, now, finished ? now : null, runId)
    .run();
}

export async function projectMemory(env: Env, projectId: string, limit = 6): Promise<{ key: string; value: string }[]> {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM project_memory WHERE project_id = ? ORDER BY created_at DESC LIMIT ?",
  )
    .bind(projectId, limit)
    .all<{ key: string; value: string }>();
  return rows.results ?? [];
}
