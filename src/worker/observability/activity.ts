import type { Env } from "../env";
import { run } from "../db";
import { nowIso, prefixed } from "../lib/ids";

export type ActivityStage =
  | "primary_selected"
  | "primary_failed"
  | "provider_exhausted"
  | "backup_selected"
  | "backup_completed"
  | "attempt_succeeded"
  | "attempt_abandoned";

export interface ActivityInput {
  runId: string | null;
  agentRunId?: string | null;
  attempt?: number | null;
  stage: ActivityStage;
  provider?: string | null;
  model?: string | null;
  endpointId?: string | null;
  errorClass?: string | null;
  detail?: string | null;
}

/**
 * One ordered trail per call: which endpoint was chosen first, why it failed, whether the provider
 * was exhausted, which backup was chosen and whether it finished. Reading the log in order tells the
 * whole failover story without inferring it from attempt rows.
 */
export async function logActivity(env: Env, input: ActivityInput): Promise<void> {
  try {
    await run(
      env.DB,
      `INSERT INTO provider_activity_log (activity_id, run_id, agent_run_id, attempt_number, stage, provider,
         model_id, endpoint_id, error_class, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      prefixed("act"),
      input.runId,
      input.agentRunId ?? null,
      input.attempt ?? null,
      input.stage,
      input.provider ?? null,
      input.model ?? null,
      input.endpointId ?? null,
      input.errorClass ?? null,
      input.detail ? input.detail.slice(0, 400) : null,
      nowIso(),
    );
  } catch {
    // Observability must never fail a model call.
  }
}
