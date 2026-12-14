import { describe, expect, it } from "vitest";
import { classifyIntent, fallbackPlan, selectAgents, validatePlan } from "../../src/worker/agents/planner";
import type { AgentRecord, ExecutionMode } from "../../src/shared/types";

function agent(slug: string, overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "agent-" + slug,
    slug,
    name: slug,
    role: "role",
    description: "",
    enabled: 1,
    provider: "mock",
    model_id: "mock/planner-v1",
    fallback_models: [],
    system_prompt: "x".repeat(40),
    tools: [],
    input_modalities: ["text"],
    output_contract: "markdown",
    temperature: 0.2,
    max_output_tokens: 1200,
    timeout_ms: 20000,
    retries: 1,
    max_parallel: 2,
    daily_request_budget: 50,
    version: 1,
    last_health_status: null,
    last_health_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const AGENTS: AgentRecord[] = [
  agent("planner"),
  agent("creative_researcher"),
  agent("general_researcher"),
  agent("graphic_analyst"),
  agent("motion_analyst"),
  agent("reviewer"),
  agent("synthesizer"),
  agent("quality_evaluator", { enabled: 0 }),
];

function plan(overrides: Record<string, unknown> = {}) {
  return {
    intent: "visual-direction",
    summary: "Reference-led visual direction",
    tasks: [
      {
        key: "research",
        title: "Reference research",
        description: "Collect real references with URLs",
        agent_id: "creative_researcher",
        depends_on: [],
        required_tools: ["web_search"],
        required_modalities: ["text"],
        acceptance_criteria: ["Every reference carries a URL"],
      },
      {
        key: "synthesis",
        title: "Synthesise the direction",
        description: "Write the direction from the references",
        agent_id: "synthesizer",
        depends_on: ["research"],
        required_tools: [],
        required_modalities: ["text"],
        acceptance_criteria: [],
      },
    ],
    estimated_model_calls: 4,
    acceptance_criteria: [],
    needs_motion_analysis: false,
    needs_visual_analysis: true,
    notes: "",
    ...overrides,
  };
}

describe("classifyIntent", () => {
  it("detects a motion brief", () => {
    expect(classifyIntent("Motion direction for a kinetic title sequence")).toBe("motion-direction");
  });

  it("detects a visual direction brief", () => {
    expect(classifyIntent("Editorial poster direction with a restrained palette")).toBe("visual-direction");
  });

  it("detects an execution brief", () => {
    expect(classifyIntent("Build the API endpoint and fix the bug")).toBe("execution");
  });

  it("lets a visual keyword win over an execution keyword", () => {
    expect(classifyIntent("Build the landing page and fix the layout")).toBe("visual-direction");
  });

  it("detects a review brief only at the start of the text", () => {
    expect(classifyIntent("Review the last direction")).toBe("review");
    expect(classifyIntent("Please review the last direction")).not.toBe("review");
  });

  it("defaults to research", () => {
    expect(classifyIntent("Where can I read about Arabic calligraphy history?")).toBe("research");
  });
});

describe("selectAgents", () => {
  it("falls back to the synthesizer in single mode", () => {
    const chosen = selectAgents(AGENTS, "single", []);
    expect(chosen.map((a) => a.slug)).toEqual(["synthesizer"]);
  });

  it("respects an explicit selection in single mode", () => {
    const chosen = selectAgents(AGENTS, "single", ["agent-reviewer"]);
    expect(chosen.map((a) => a.slug)).toEqual(["reviewer"]);
  });

  it("returns the research team in research mode", () => {
    const chosen = selectAgents(AGENTS, "research", []);
    expect(chosen.map((a) => a.slug)).toEqual([
      "creative_researcher",
      "general_researcher",
      "reviewer",
      "synthesizer",
    ]);
  });

  it("never returns a disabled agent", () => {
    for (const mode of ["auto", "full", "creative", "motion", "review", "custom"] as ExecutionMode[]) {
      const slugs = selectAgents(AGENTS, mode, []).map((a) => a.slug);
      expect(slugs).not.toContain("quality_evaluator");
    }
  });

  it("falls back to a working team when custom selection is empty", () => {
    const chosen = selectAgents(AGENTS, "custom", []);
    expect(chosen.map((a) => a.slug)).toEqual(["creative_researcher", "reviewer", "synthesizer"]);
  });
});

describe("validatePlan", () => {
  it("accepts a well formed plan and resolves agent ids", () => {
    const result = validatePlan(plan(), AGENTS, new Set());
    expect(result.ok).toBe(true);
    expect(result.plan?.tasks.map((t) => t.agent_id)).toEqual(["agent-creative_researcher", "agent-synthesizer"]);
    expect(result.plan?.estimated_model_calls).toBeGreaterThanOrEqual(4);
  });

  it("rejects an unknown agent", () => {
    const candidate = plan();
    candidate.tasks[0].agent_id = "ghost_agent";
    const result = validatePlan(candidate, AGENTS, new Set());
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("unknown agent");
  });

  it("rejects a disabled agent", () => {
    const candidate = plan();
    candidate.tasks[0].agent_id = "quality_evaluator";
    const result = validatePlan(candidate, AGENTS, new Set());
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("disabled agent");
  });

  it("rejects an agent outside the selected team", () => {
    const result = validatePlan(plan(), AGENTS, new Set(["agent-creative_researcher"]));
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("outside the selected team");
  });

  it("rejects duplicate task keys", () => {
    const candidate = plan();
    candidate.tasks[1].key = "research";
    const result = validatePlan(candidate, AGENTS, new Set());
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("duplicate task key");
  });

  it("rejects a dependency on a task that does not exist", () => {
    const candidate = plan();
    candidate.tasks[1].depends_on = ["missing_task"];
    const result = validatePlan(candidate, AGENTS, new Set());
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("unknown task");
  });

  it("rejects a dependency cycle", () => {
    const candidate = plan();
    candidate.tasks[0].depends_on = ["synthesis"];
    candidate.tasks[1].depends_on = ["research"];
    const result = validatePlan(candidate, AGENTS, new Set());
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("cycle");
  });

  it("rejects a plan above the task cap", () => {
    const candidate = plan();
    const result = validatePlan(candidate, AGENTS, new Set(), 1);
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("maximum is 1");
  });

  it("rejects malformed planner output", () => {
    const result = validatePlan({ intent: "x", tasks: [] }, AGENTS, new Set());
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

describe("fallbackPlan", () => {
  it("builds a valid plan when the planner fails", () => {
    const built = fallbackPlan("Motion direction for a luxury watch film", "auto", AGENTS);
    const result = validatePlan(built, AGENTS, new Set());
    expect(result.ok).toBe(true);
    expect(built.tasks.length).toBeGreaterThanOrEqual(3);
  });

  it("is deterministic for the same brief and mode", () => {
    const a = fallbackPlan("Editorial poster direction", "creative", AGENTS);
    const b = fallbackPlan("Editorial poster direction", "creative", AGENTS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("only depends on keys that exist in the plan", () => {
    const built = fallbackPlan("Visual direction for a brand refresh", "creative", AGENTS);
    const keys = new Set(built.tasks.map((t) => t.key));
    for (const task of built.tasks) {
      for (const dep of task.depends_on) expect(keys.has(dep)).toBe(true);
    }
  });
});
