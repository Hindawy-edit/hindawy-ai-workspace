import { releaseStaleReservations } from "../quota";
import type { Env } from "../env";
import { run } from "../db";
import { nowIso } from "../lib/ids";
import { emitEvent } from "../events";
import { phaseStart, phasePlan, phaseExecute, loadTasks } from "./engine";
import { phaseReview, phaseSynthesize, phaseFinalize, type ReviewOutcome } from "./deliver";
import { setRunStatus } from "./context";

const MAX_REVISION_CYCLES = 2;

export interface PipelineResult {
  status: "completed" | "partial" | "failed";
  messageId: string | null;
  revisionCycles: number;
}

/** Marks upstream tasks for rework so the dispatcher picks them up again. */
export async function requestRevision(
  env: Env,
  runId: string,
  conversationId: string,
  review: ReviewOutcome,
): Promise<string[]> {
  const tasks = await loadTasks(env, runId);
  const targets = tasks.filter((t) => t.status === "completed" && t.task_key !== "review" && t.task_key !== "answer");
  for (const task of targets) {
    await run(
      env.DB,
      "UPDATE tasks SET status = 'revision_required', attempt = attempt + 1, updated_at = ? WHERE id = ?",
      nowIso(),
      task.id,
    );
    await emitEvent(env, {
      runId,
      conversationId,
      type: "task.revision_required",
      taskId: task.id,
      payload: { key: task.task_key, verdict: review.verdict },
    });
  }
  return targets.map((t) => t.task_key);
}

/**
 * The whole message-to-result pipeline as plain async functions. Used directly by the
 * inline orchestrator (development and tests) and step-by-step by the Workflow.
 */
export async function runPipeline(env: Env, runId: string): Promise<PipelineResult> {
  // A worker that crashed mid-call cannot settle its own reservation. Release anything abandoned
  // before this run competes for the same pool. Best effort: this must never stop the run.
  try {
    await releaseStaleReservations(env);
  } catch {
    // ignore: the pool keeps a stale hold rather than the run failing to start
  }
  try {
    await phaseStart(env, runId);
    await phasePlan(env, runId);
    const first = await phaseExecute(env, runId);
    const conversationId = await conversationIdOf(env, runId);

    let review = await phaseReview(env, runId);
    let cycles = 0;
    while (review.verdict === "revise" && cycles < MAX_REVISION_CYCLES) {
      cycles++;
      await setRunStatus(env, runId, "revision");
      const keys = await requestRevision(env, runId, conversationId, review);
      if (!keys.length) break;
      await phaseExecute(env, runId, { onlyKeys: keys, feedback: review.review });
      review = await phaseReview(env, runId);
    }

    if (first.filter((o) => o.ok).length === 0) {
      await phaseFinalize(env, runId, "failed", null, "No agent task completed");
      return { status: "failed", messageId: null, revisionCycles: cycles };
    }

    const { messageId, partial } = await phaseSynthesize(env, runId, review);
    const status = partial ? "partial" : "completed";
    await phaseFinalize(env, runId, status, messageId);
    return { status, messageId, revisionCycles: cycles };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await phaseFinalize(env, runId, "failed", null, message);
    return { status: "failed", messageId: null, revisionCycles: 0 };
  }
}

async function conversationIdOf(env: Env, runId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT conversation_id FROM workflow_runs WHERE id = ?")
    .bind(runId)
    .first<{ conversation_id: string }>();
  return row?.conversation_id ?? "";
}
