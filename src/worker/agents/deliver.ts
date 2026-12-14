import type { Env } from "../env";
import { all, first, run } from "../db";
import { ApiError } from "../lib/errors";
import { nowIso, prefixed } from "../lib/ids";
import { emitEvent } from "../events";
import { loadRun, setRunStatus, type RunContext } from "./context";
import { callAgent, promptSectionsFromParts } from "./call";
import { loadTasks, briefText } from "./engine";

/**
 * Starts the oldest parked run of a conversation. A message sent while a run was active is
 * parked as status 'waiting' instead of rejected, and the run that finishes dispatches it, so
 * one conversation runs one pipeline at a time without bouncing the user.
 */
export async function dispatchNextWaitingRun(env: Env, conversationId: string): Promise<string | null> {
  const next = await first<{ id: string }>(
    env.DB,
    "SELECT id FROM workflow_runs WHERE conversation_id = ? AND status = 'waiting' ORDER BY created_at ASC LIMIT 1",
    conversationId,
  );
  if (!next) return null;
  await run(env.DB, "UPDATE workflow_runs SET status = 'queued', updated_at = ? WHERE id = ?", nowIso(), next.id);
  const orchestrator = env.ORCHESTRATOR ?? (env.ENVIRONMENT === "production" ? "workflow" : "inline");
  try {
    if (orchestrator === "workflow" && env.RUN_WORKFLOW) {
      await env.RUN_WORKFLOW.create({ id: "run-" + next.id.toLowerCase(), params: { runId: next.id } });
    } else {
      const { runPipeline } = await import("./pipeline");
      void runPipeline(env, next.id);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A parked run moved to queued must not stay queued when the start call fails: the
    // conversation would wait forever for a run nothing is executing.
    const now = nowIso();
    await run(
      env.DB,
      "UPDATE workflow_runs SET status = 'failed', error = ?, updated_at = ?, completed_at = ? WHERE id = ?",
      "could not start the parked run: " + message.slice(0, 300),
      now,
      now,
      next.id,
    );
    await emitEvent(env, {
      runId: next.id,
      conversationId,
      type: "run.failed",
      payload: { error: "could not start the parked run: " + message.slice(0, 200) },
    });
    return null;
  }
  return next.id;
}

export interface ReviewOutcome {
  /** "skipped" is not a pass: it means no independent review produced a verdict. */
  verdict: "pass" | "revise" | "skipped";
  review: string;
  skipped?: boolean;
  /** A second, independent scored opinion. Null when no evaluator ran or its answer was unusable. */
  quality?: { score: number; notes: string } | null;
}

/**
 * The evaluator is asked for JSON. Anything else is treated as no score rather than as a zero or a
 * ten: an unparseable answer is not evidence of quality either way.
 */
/**
 * Only an explicit verdict counts. An empty body, a JSON blob or a refusal is not a pass: it is
 * "skipped", the state that already means "no independent verdict was produced". Before this, any
 * answer without the word "revise" was recorded as a pass, so a silent or unusable reviewer looked
 * like an approval.
 */
export function parseVerdict(text: string): "pass" | "revise" | "skipped" {
  if (/verdict:\s*revise/i.test(text)) return "revise";
  if (/verdict:\s*pass/i.test(text)) return "pass";
  return "skipped";
}

export function parseQualityScore(text: string): { score: number; notes: string } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as { score?: unknown; notes?: unknown };
    const score = typeof parsed.score === "number" ? parsed.score : Number(parsed.score);
    if (!Number.isFinite(score)) return null;
    return { score: Math.max(0, Math.min(10, Math.round(score))), notes: String(parsed.notes ?? "").slice(0, 400) };
  } catch {
    return null;
  }
}

/** A second, independent opinion with a number, when the evaluator is enabled and answers in JSON. */
async function scoreQuality(
  env: Env,
  ctx: RunContext,
  runId: string,
  material: string,
): Promise<{ score: number; notes: string } | null> {
  const evaluator = ctx.agents.find((a) => a.slug === "quality_evaluator" && a.enabled === 1);
  if (!evaluator) return null;
  try {
    const evaluatorParts: { section: "task_text" | "prior_outputs"; text: string }[] = [
      {
        section: "task_text",
        text:
          "Score this work from 0 to 10 on how well it answers the brief, how well its claims are supported by its sources, and how clear it is.\n" +
          'Return only JSON: {"score": <0-10>, "notes": "<one sentence>"}.\n\nWork:',
      },
      { section: "prior_outputs", text: material },
    ];
    const evaluatorPrompt = evaluatorParts.map((p) => p.text).join("\n\n");
    const result = await callAgent(env, {
      runId,
      promptSections: promptSectionsFromParts(evaluator.system_prompt, evaluatorParts),
      agent: evaluator,
      messages: [
        { role: "system", content: evaluator.system_prompt },
        { role: "user", content: evaluatorPrompt },
      ],
      fixture: { mode: ctx.run.mode },
    });
    const quality = parseQualityScore(result.text);
    await emitEvent(env, {
      runId,
      conversationId: ctx.run.conversation_id,
      type: "review.completed",
      agentId: evaluator.id,
      payload: { verdict: "scored", quality_score: quality?.score ?? null, quality_notes: quality?.notes ?? "", parsed: Boolean(quality) },
    });
    return quality;
  } catch (err) {
    await emitEvent(env, {
      runId,
      conversationId: ctx.run.conversation_id,
      type: "review.completed",
      agentId: evaluator.id,
      payload: { verdict: "scored", quality_score: null, error: (err as Error).message.slice(0, 200) },
    });
    return null;
  }
}

async function skippedReview(env: Env, runId: string, reason: string, reviewerId: string | null): Promise<ReviewOutcome> {
  const row = await env.DB.prepare("SELECT conversation_id FROM workflow_runs WHERE id = ?")
    .bind(runId)
    .first<{ conversation_id: string }>();
  await emitEvent(env, {
    runId,
    conversationId: row?.conversation_id ?? "",
    type: "review.completed",
    agentId: reviewerId,
    payload: { verdict: "skipped", skipped: true, reason: reason.slice(0, 200) },
  });
  return { verdict: "skipped", review: reason, skipped: true };
}

export async function phaseReview(env: Env, runId: string): Promise<ReviewOutcome> {
  const ctx = await loadRun(env, runId);
  const reviewer = ctx.agents.find((a) => a.slug === "reviewer" && a.enabled === 1);
  if (!reviewer) {
    return skippedReview(env, runId, "the reviewer agent is disabled", null);
  }

  const outputs = await all<{ agent_name: string; output: string }>(
    env.DB,
    "SELECT agent_name, output FROM agent_runs WHERE run_id = ? AND status = 'completed' ORDER BY started_at ASC",
    runId,
  );
  if (!outputs.length) {
    return skippedReview(env, runId, "there was no completed agent output to review", reviewer.id);
  }

  await setRunStatus(env, runId, "reviewing");
  await emitEvent(env, {
    runId,
    conversationId: ctx.run.conversation_id,
    type: "review.started",
    agentId: reviewer.id,
    payload: { reviewers: 1, blind: true },
  });

  const material = outputs.map((o) => "### " + o.agent_name + "\n" + o.output.slice(0, 4000)).join("\n\n");
  try {
    const reviewerParts: { section: "task_text" | "prior_outputs"; text: string }[] = [
      {
        section: "task_text",
        text: "Work to review (blind review: no other verdict was shown to you):",
      },
      { section: "prior_outputs", text: material },
      {
        section: "task_text",
        text: "Return a verdict line in the form 'Verdict: pass' or 'Verdict: revise', then numbered problems.",
      },
    ];
    const reviewerPrompt = reviewerParts.map((p) => p.text).join("\n\n");
    const result = await callAgent(env, {
      runId,
      promptSections: promptSectionsFromParts(reviewer.system_prompt, reviewerParts),
      agent: reviewer,
      messages: [
        { role: "system", content: reviewer.system_prompt },
        { role: "user", content: reviewerPrompt },
      ],
      fixture: { brief: ctx.message.content, mode: ctx.run.mode },
    });
    const verdict = parseVerdict(result.text);
    await emitEvent(env, {
      runId,
      conversationId: ctx.run.conversation_id,
      type: "review.completed",
      agentId: reviewer.id,
      payload:
        verdict === "skipped"
          ? { verdict, skipped: true, reason: "the reviewer answer carried no explicit verdict", preview: result.text.slice(0, 400) }
          : { verdict, preview: result.text.slice(0, 400) },
    });
    const quality = await scoreQuality(env, ctx, runId, material);
    if (verdict === "skipped") {
      return { verdict, review: "the reviewer produced no explicit verdict", skipped: true, quality };
    }
    return { verdict, review: result.text, quality };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return skippedReview(
      env,
      runId,
      "the review step failed with " + message.slice(0, 200),
      reviewer.id,
    );
  }
}

export interface DeliveryStatusInput {
  taskCount: number;
  incomplete: { title: string; status: string }[];
  review: ReviewOutcome;
}

/**
 * The footer is the only place the user learns whether the work and the review actually finished, so
 * it is a pure function with its own tests: a skipped review never reads as a passing one, and a
 * task left blocked or queued always makes the answer partial.
 */
export function deliveryStatus(input: DeliveryStatusInput): { partial: boolean; footer: string } {
  const partial = input.incomplete.length > 0;
  const reviewLine =
    input.review.verdict === "skipped"
      ? "no independent review ran: " + input.review.review.replace(/\s+/g, " ").replace(/\.$/, "").slice(0, 200) + "."
      : "review verdict: " + input.review.verdict + ".";
  const qualityLine = input.review.quality ? " quality score: " + input.review.quality.score + "/10." : "";
  const footer = partial
    ? "\n\n---\n**Status: partial.** " +
      input.incomplete.length +
      " task(s) did not complete: " +
      input.incomplete.map((t) => t.title + " (" + t.status + ")").join(", ") +
      ". " +
      reviewLine +
      qualityLine
    : "\n\n---\n**Status: complete.** " + input.taskCount + " task(s) ran; " + reviewLine + qualityLine;
  return { partial, footer };
}

export async function phaseSynthesize(
  env: Env,
  runId: string,
  review: ReviewOutcome,
): Promise<{ messageId: string; partial: boolean }> {
  const ctx = await loadRun(env, runId);
  const synth = ctx.agents.find((a) => a.slug === "synthesizer" && a.enabled === 1) ?? ctx.agents.find((a) => a.enabled === 1);
  if (!synth) throw new ApiError("no_synthesizer", "No synthesizer agent is enabled", 409);

  const outputs = await all<{ agent_name: string; output: string; status: string }>(
    env.DB,
    "SELECT agent_name, output, status FROM agent_runs WHERE run_id = ? ORDER BY started_at ASC",
    runId,
  );
  const tasks = await loadTasks(env, runId);
  // Anything that is not completed is incomplete work. Blocked, queued, waiting and
  // revision_required used to be ignored here, so a run with three blocked tasks reported itself
  // complete because only "failed" and "waiting" were counted.
  const incomplete = tasks.filter((t) => t.status !== "completed");
  const sources = await all<{ title: string; url: string; verification_status: string }>(
    env.DB,
    "SELECT title, url, verification_status FROM research_sources WHERE run_id = ? ORDER BY created_at ASC",
    runId,
  );

  const synthParts: { section: "brief" | "prior_outputs" | "feedback" | "sources" | "task_text"; text: string }[] = [
    { section: "brief", text: "USER BRIEF:\n" + briefText(ctx.message.content) },
    {
      section: "prior_outputs",
      text:
        "AGENT OUTPUT:\n" +
        outputs
          .filter((o) => o.status === "completed")
          .map((o) => "### " + o.agent_name + "\n" + o.output.slice(0, 4000))
          .join("\n\n"),
    },
    { section: "feedback", text: "REVIEW:\n" + review.review.slice(0, 2500) },
    {
      section: "sources",
      text:
        "SOURCES:\n" +
        (sources.length ? sources.map((s) => "- [" + s.verification_status + "] " + s.title + " - " + s.url).join("\n") : "none"),
    },
    {
      section: "task_text",
      text: incomplete.length
        ? "TASKS THAT DID NOT COMPLETE:\n" + incomplete.map((t) => "- " + t.title + " (" + t.status + "): " + (t.error ?? "no result")).join("\n")
        : "",
    },
    {
      section: "task_text",
      text: "Write the final answer. Mark it partial if any task failed or quota ran out. Keep source URLs. Separate facts, interpretation and recommendation.",
    },
  ];
  const prompt = synthParts
    .filter((p) => p.text)
    .map((p) => p.text)
    .join("\n\n");

  const result = await callAgent(env, {
    runId,
    promptSections: promptSectionsFromParts(synth.system_prompt, synthParts),
    agent: synth,
    messages: [
      { role: "system", content: synth.system_prompt },
      { role: "user", content: prompt },
    ],
    fixture: { brief: ctx.message.content, mode: ctx.run.mode },
  });

  const { partial, footer } = deliveryStatus({ taskCount: tasks.length, incomplete, review });

  const messageId = prefixed("msg");
  await run(
    env.DB,
    "INSERT INTO messages (id, conversation_id, run_id, role, agent_id, content, status, provider_mode, created_at) VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?)",
    messageId,
    ctx.run.conversation_id,
    runId,
    synth.id,
    result.text + footer,
    partial ? "partial" : "complete",
    ctx.run.provider_mode,
    nowIso(),
  );
  await run(env.DB, "UPDATE conversations SET updated_at = ? WHERE id = ?", nowIso(), ctx.run.conversation_id);
  await run(env.DB, "UPDATE projects SET updated_at = ? WHERE id = ?", nowIso(), ctx.run.project_id);

  return { messageId, partial };
}

export async function phaseFinalize(
  env: Env,
  runId: string,
  status: "completed" | "partial" | "failed" | "cancelled",
  messageId: string | null,
  error: string | null = null,
): Promise<void> {
  const ctx = await loadRun(env, runId);
  await setRunStatus(env, runId, status, error);
  const type =
    status === "completed"
      ? "run.completed"
      : status === "partial"
        ? "run.partial"
        : status === "cancelled"
          ? "run.cancelled"
          : "run.failed";
  await emitEvent(env, {
    runId,
    conversationId: ctx.run.conversation_id,
    type,
    payload: { status, message_id: messageId, error: error ? error.slice(0, 300) : null },
  });
  await dispatchNextWaitingRun(env, ctx.run.conversation_id);
}
