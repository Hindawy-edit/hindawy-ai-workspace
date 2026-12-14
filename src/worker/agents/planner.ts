import type { Env } from "../env";
import type { AgentRecord, Attachment, ExecutionMode, PlanTask, RunPlan } from "../../shared/types";
import { runPlanSchema, type RunPlanInput } from "../../shared/schemas";
import { callAgent, promptSectionsFromParts } from "./call";
import type { RunContext } from "./context";
import { projectMemory } from "./context";
import { emitEvent } from "../events";
import { SPECIALIST_SLUGS, routeMediaTask, type MediaRoute } from "../routing/media";

const VISUAL = /style|design|visual|layout|typograph|type|colour|color|poster|brand|logo|grid|composition|palette|moodboard|reference/i;
const MOTION = /motion|animat|video|reel|after effects|easing|kinetic|transition|camera|frame|timeline/i;

export function classifyIntent(brief: string): "motion-direction" | "visual-direction" | "research" | "review" | "execution" {
  if (/^(review|critique|audit)\b/i.test(brief.trim())) return "review";
  if (MOTION.test(brief)) return "motion-direction";
  if (VISUAL.test(brief)) return "visual-direction";
  if (/\b(code|script|implement|build|write the|fix)\b/i.test(brief)) return "execution";
  return "research";
}

/**
 * Chooses the agent set for a mode. Auto mode leaves the choice to the planner, bounded by
 * enabled agents. When the request carries media, the deterministic media route decides which
 * of the three video/visual specialists may be used, so a long video is not sent to all three.
 */
export function selectAgents(
  agents: AgentRecord[],
  mode: ExecutionMode,
  selectedIds: string[],
  media?: MediaRoute,
): AgentRecord[] {
  const enabled = agents.filter((a) => a.enabled === 1);
  const bySlug = (slug: string) => enabled.filter((a) => a.slug === slug);
  const pick = (...slugs: string[]) => slugs.flatMap((s) => bySlug(s));

  switch (mode) {
    case "single": {
      const chosen = selectedIds.length ? enabled.filter((a) => selectedIds.includes(a.id)) : bySlug("synthesizer");
      return chosen.length ? chosen : bySlug("synthesizer");
    }
    case "custom": {
      const chosen = enabled.filter((a) => selectedIds.includes(a.id));
      return chosen.length ? chosen : pick("creative_researcher", "reviewer", "synthesizer");
    }
    case "full":
      return enabled;
    case "research":
      return pick("creative_researcher", "general_researcher", "reviewer", "synthesizer");
    case "creative":
      return pick("creative_researcher", "graphic_analyst", "reviewer", "synthesizer");
    case "motion":
      return pick("creative_researcher", "motion_analyst", "graphic_analyst", "reviewer", "synthesizer");
    case "review":
      return pick("reviewer", "synthesizer");
    case "auto":
    default: {
      if (!media) return enabled;
      const wanted = new Set<string>(media.agents);
      return enabled.filter((a) => !SPECIALIST_SLUGS.includes(a.slug) || wanted.has(a.slug));
    }
  }
}

export interface PlanValidation {
  ok: boolean;
  errors: string[];
  plan?: RunPlan;
}

/** Application-side plan validation. The planner cannot invent agents, tools or cycles. */
export function validatePlan(
  candidate: unknown,
  agents: AgentRecord[],
  allowedIds: Set<string>,
  maxTasks = 8,
): PlanValidation {
  const parsed = runPlanSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message) };
  }
  const input: RunPlanInput = parsed.data;
  const errors: string[] = [];
  if (input.tasks.length > maxTasks) errors.push("plan has " + input.tasks.length + " tasks, maximum is " + maxTasks);

  const byId = new Map(agents.map((a) => [a.id, a]));
  const bySlug = new Map(agents.map((a) => [a.slug, a]));
  const keys = new Set<string>();

  for (const task of input.tasks) {
    if (keys.has(task.key)) errors.push("duplicate task key " + task.key);
    keys.add(task.key);
  }

  const resolved: PlanTask[] = [];
  for (const task of input.tasks) {
    const agent = byId.get(task.agent_id) ?? bySlug.get(task.agent_id);
    if (!agent) {
      errors.push("task " + task.key + " references unknown agent " + task.agent_id);
      continue;
    }
    if (agent.enabled !== 1) errors.push("task " + task.key + " uses disabled agent " + agent.slug);
    if (allowedIds.size && !allowedIds.has(agent.id)) errors.push("task " + task.key + " uses agent outside the selected team");
    for (const dep of task.depends_on) {
      if (!input.tasks.some((t) => t.key === dep)) errors.push("task " + task.key + " depends on unknown task " + dep);
    }
    resolved.push({ ...task, agent_id: agent.id });
  }

  // Cycle detection over declared dependencies.
  const graph = new Map(resolved.map((t) => [t.key, t.depends_on]));
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (key: string): boolean => {
    if (done.has(key)) return true;
    if (visiting.has(key)) return false;
    visiting.add(key);
    for (const dep of graph.get(key) ?? []) {
      if (!visit(dep)) return false;
    }
    visiting.delete(key);
    done.add(key);
    return true;
  };
  for (const key of graph.keys()) {
    if (!visit(key)) {
      errors.push("plan contains a dependency cycle at " + key);
      break;
    }
  }

  const estimated = input.tasks.length + 2;
  if (input.estimated_model_calls > 24) errors.push("estimated_model_calls above the per-run cap of 24");

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    plan: { ...input, tasks: resolved, estimated_model_calls: Math.max(input.estimated_model_calls, estimated) },
  };
}

/**
 * A run that carries an image must contain a task for an image-capable agent, whatever the planner
 * decided. Without this, an image-bearing brief that classifies as research produced a text-only
 * plan and the images never reached a model, which was observed live.
 */
export function ensureVisualTask(plan: RunPlan, attachments: Attachment[], agents: AgentRecord[]): RunPlan {
  const hasImage = attachments.some((a) => a.kind === "image");
  if (!hasImage) return plan;
  const imageAgents = agents.filter((a) => a.enabled === 1 && a.input_modalities.includes("image"));
  if (!imageAgents.length) return plan;
  const alreadyCovered = plan.tasks.some((t) => imageAgents.some((a) => a.id === t.agent_id));
  if (alreadyCovered) return plan;
  const analyst = imageAgents.find((a) => a.slug === "graphic_analyst") ?? imageAgents[0];
  const task: PlanTask = {
    key: "visual-analysis",
    title: "Image analysis",
    description: "Inspect the attached image(s) and report only what is visible in them.",
    agent_id: analyst.id,
    depends_on: [],
    required_tools: [],
    required_modalities: ["image"],
    acceptance_criteria: ["Describes only what is visible", "Inference is marked as inference"],
  };
  return { ...plan, tasks: [...plan.tasks, task], estimated_model_calls: plan.estimated_model_calls + 1 };
}

/** Deterministic plan used when the planner output fails validation or the provider is unavailable. */
export function fallbackPlan(brief: string, mode: ExecutionMode, agents: AgentRecord[]): RunPlan {
  const intent = mode === "review" ? "review" : classifyIntent(brief);
  const enabled = agents.filter((a) => a.enabled === 1);
  const find = (slug: string) => enabled.find((a) => a.slug === slug);
  const tasks: PlanTask[] = [];
  const wantsVisual = intent === "visual-direction" || mode === "creative";
  const wantsMotion = intent === "motion-direction" || mode === "motion";

  const researcher = find("creative_researcher") ?? find("general_researcher");
  const media = routeMediaTask({ brief, mode });
  const analyst =
    find(media.agents[0]) ?? (wantsMotion ? find("motion_analyst") : find("graphic_analyst"));
  const reviewer = find("reviewer");

  if (mode !== "review" && researcher) {
    tasks.push({
      key: "research",
      title: "Reference research",
      description: "Collect real references with source URLs for: " + brief.slice(0, 240),
      agent_id: researcher.id,
      depends_on: [],
      required_tools: ["web_search", "verify_source"],
      required_modalities: ["text"],
      acceptance_criteria: ["Every reference carries a source URL", "Observed facts separated from interpretation"],
    });
  }
  if (analyst && (wantsVisual || wantsMotion)) {
    tasks.push({
      key: "analysis",
      title: wantsMotion ? "Motion and timing analysis" : "Visual and style analysis",
      description: "Analyse the references for the brief: " + brief.slice(0, 200),
      agent_id: analyst.id,
      depends_on: tasks.length ? ["research"] : [],
      required_tools: [],
      required_modalities: ["text"],
      acceptance_criteria: ["Timestamps or section structure", "Inference marked as inference"],
    });
  }
  if (mode === "review" && reviewer) {
    tasks.push({
      key: "review-direct",
      title: "Direct critique",
      description: "Critique the supplied material: " + brief.slice(0, 240),
      agent_id: reviewer.id,
      depends_on: [],
      required_tools: [],
      required_modalities: ["text"],
      acceptance_criteria: ["Concrete problems", "Verdict"],
    });
  }
  if (reviewer && mode !== "single" && mode !== "review") {
    tasks.push({
      key: "review",
      title: "Independent review",
      description: "Blind review of the collected work.",
      agent_id: reviewer.id,
      depends_on: tasks.map((t) => t.key),
      required_tools: [],
      required_modalities: ["text"],
      acceptance_criteria: ["Verdict pass or revise", "No rewriting"],
    });
  }
  if (!tasks.length) {
    const synth = find("synthesizer") ?? enabled[0];
    if (!synth) throw new Error("No enabled agents available to plan a run");
    tasks.push({
      key: "answer",
      title: "Direct answer",
      description: brief.slice(0, 400),
      agent_id: synth.id,
      depends_on: [],
      required_tools: [],
      required_modalities: ["text"],
      acceptance_criteria: ["Answers the request"],
    });
  }

  return {
    intent,
    summary: "Deterministic fallback plan (" + tasks.length + " tasks) because the planner model output could not be validated.",
    tasks,
    estimated_model_calls: tasks.length + 2,
    acceptance_criteria: [
      "Every reference carries a clickable source URL",
      "Facts, interpretation and recommendation are separated",
      "Unsupported claims are marked",
    ],
    needs_motion_analysis: wantsMotion,
    needs_visual_analysis: wantsVisual,
    notes: "fallback-plan",
  };
}

export interface PlanOutcome {
  plan: RunPlan;
  source: "model" | "fallback";
  notes: string;
}

export async function createPlan(
  env: Env,
  ctx: RunContext,
  allowed: AgentRecord[],
): Promise<PlanOutcome> {
  const planner = ctx.agents.find((a) => a.slug === "planner" && a.enabled === 1);
  const memory = await projectMemory(env, ctx.project.id);
  const attachmentNote = ctx.attachments.length
    ? ctx.attachments.map((a) => a.kind + " " + a.filename + " (" + a.byte_size + " bytes)").join(", ")
    : "none";

  if (!planner) {
    return { plan: fallbackPlan(ctx.message.content, ctx.run.mode, allowed), source: "fallback", notes: "planner agent disabled" };
  }

  const roster = allowed.map((a) => a.slug + " (" + a.role + "): " + a.description).join("\n");
  const plannerParts: { section: "task_text" | "brief" | "other"; text: string }[] = [
    { section: "task_text", text: "Request mode: " + ctx.run.mode },
    {
      section: "task_text",
      text: "Project: " + ctx.project.name + (ctx.project.description ? " - " + ctx.project.description : ""),
    },
    { section: "task_text", text: "Attachments: " + attachmentNote },
    {
      section: "other",
      text: memory.length
        ? "Project memory:\n" + memory.map((m) => "- " + m.key + ": " + m.value).join("\n")
        : "Project memory: none",
    },
    { section: "task_text", text: "Available agents:\n" + roster },
    { section: "brief", text: "User request:\n" + ctx.message.content },
    { section: "task_text", text: "Return only the JSON plan object." },
  ];
  const userPrompt = plannerParts.map((p) => p.text).join("\n\n");

  try {
    const result = await callAgent(env, {
      runId: ctx.run.id,
      promptSections: promptSectionsFromParts(planner.system_prompt, plannerParts),
      agent: planner,
      messages: [
        { role: "system", content: planner.system_prompt },
        { role: "user", content: userPrompt },
      ],
      json: true,
      fixture: { brief: ctx.message.content, mode: ctx.run.mode },
    });

    const candidate = extractJson(result.text);
    const validation = validatePlan(candidate, ctx.agents, new Set(allowed.map((a) => a.id)));
    if (!validation.ok || !validation.plan) {
      const fallback = fallbackPlan(ctx.message.content, ctx.run.mode, allowed);
      return {
        plan: ensureVisualTask(fallback, ctx.attachments, allowed),
        source: "fallback",
        notes: "planner output rejected: " + validation.errors.slice(0, 3).join("; "),
      };
    }
    return { plan: ensureVisualTask(validation.plan, ctx.attachments, allowed), source: "model", notes: "validated plan" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await emitEvent(env, {
      runId: ctx.run.id,
      conversationId: ctx.run.conversation_id,
      type: "provider.degraded",
      agentId: planner.id,
      payload: { reason: message.slice(0, 240), fallback: "deterministic plan" },
    });
    return {
      plan: ensureVisualTask(fallbackPlan(ctx.message.content, ctx.run.mode, allowed), ctx.attachments, allowed),
      source: "fallback",
      notes: "planner call failed: " + message.slice(0, 200),
    };
  }
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}
