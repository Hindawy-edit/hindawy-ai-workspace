import { WorkflowEntrypoint, type WorkflowStep, type WorkflowEvent } from "cloudflare:workers";
import type { Env } from "../env";
import { phaseStart, phasePlan, phaseExecute, loadTasks } from "../agents/engine";
import { emitEvent } from "../events";
import { phaseReview, phaseSynthesize, phaseFinalize } from "../agents/deliver";
import { requestRevision } from "../agents/pipeline";

interface RunParams {
  runId: string;
}

/**
 * Durable orchestration. Each phase is a step so a retry resumes instead of restarting,
 * and only small values (ids, summaries, structured metadata) move between steps.
 */
export class RunWorkflow extends WorkflowEntrypoint<Env, RunParams> {
  async run(event: WorkflowEvent<RunParams>, step: WorkflowStep): Promise<unknown> {
    const { runId } = event.payload;
    const env = this.env;
    try {
      return await this.executeRun(env, runId, step);
    } catch (err) {
      // A step that exhausted its retries leaves the instance errored. Without this the run row
      // keeps its last status, so the conversation shows a spinner until the stale reaper clears it.
      await markRunFailed(env, runId, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  private async executeRun(env: Env, runId: string, step: WorkflowStep): Promise<unknown> {
    await step.do("start", async () => {
      await phaseStart(env, runId);
      return { started: true };
    });

    const plan = await step.do("plan", async () => {
      const p = await phasePlan(env, runId);
      return { intent: p.intent, tasks: p.tasks.length, estimated: p.estimated_model_calls };
    });

    await step.do("execute", async () => {
      const outcomes = await phaseExecute(env, runId);
      return { ok: outcomes.filter((o) => o.ok).length, failed: outcomes.filter((o) => !o.ok).length };
    });

    let review = await step.do("review", async () => phaseReview(env, runId));

    for (let cycle = 1; cycle <= 2; cycle++) {
      if (review.verdict !== "revise") break;
      const keys = await step.do("revision-targets-" + cycle, async () => {
        const tasks = await loadTasks(env, runId);
        return tasks.filter((t) => t.status === "completed" && t.task_key !== "review").map((t) => t.task_key);
      });
      if (!keys.length) break;
      const reviewText = review.review;
      await step.do("revise-" + cycle, async () => {
        const convId = await conversationIdOf(env, runId);
        await requestRevision(env, runId, convId, { verdict: "revise", review: reviewText });
        await phaseExecute(env, runId, { onlyKeys: keys, feedback: reviewText });
        return { revised: keys.length };
      });
      review = await step.do("re-review-" + cycle, async () => phaseReview(env, runId));
    }

    const delivered = await step.do("synthesize", async () => phaseSynthesize(env, runId, review));

    await step.do("finalize", async () => {
      await phaseFinalize(env, runId, delivered.partial ? "partial" : "completed", delivered.messageId);
      return { status: delivered.partial ? "partial" : "completed" };
    });

    return { runId, intent: plan.intent, status: delivered.partial ? "partial" : "completed" };
  }
}

export async function markRunFailed(env: Env, runId: string, reason: string): Promise<void> {
  const now = new Date().toISOString();
  const message = ("run failed: " + reason).slice(0, 400);
  try {
    await env.DB.prepare(
      "UPDATE workflow_runs SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status IN ('queued','planning','running','reviewing','revision')",
    )
      .bind(message, now, runId)
      .run();
    await env.DB.prepare(
      "UPDATE tasks SET status = 'failed', updated_at = ? WHERE run_id = ? AND status IN ('queued','running')",
    )
      .bind(now, runId)
      .run();
    const row = await env.DB.prepare("SELECT conversation_id FROM workflow_runs WHERE id = ?")
      .bind(runId)
      .first<{ conversation_id: string }>();
    if (row?.conversation_id) {
      await emitEvent(env, {
        runId,
        conversationId: row.conversation_id,
        type: "run.failed",
        payload: { reason: message },
      });
    }
  } catch {
    // Recording the failure must never mask the original error.
  }
}

async function conversationIdOf(env: Env, runId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT conversation_id FROM workflow_runs WHERE id = ?")
    .bind(runId)
    .first<{ conversation_id: string }>();
  return row?.conversation_id ?? "";
}
