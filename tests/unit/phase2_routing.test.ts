import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyRouteFailure, describeOutcome, selectionOutcome } from "../../src/worker/routing/outcomes";
import { resolveRoleRoute, roleForAgentRole, type RoleCandidate } from "../../src/worker/routing/roles";
import { ensureVisualTask } from "../../src/worker/agents/planner";
import type { AgentRecord, Attachment, PlanTask, RunPlan } from "../../src/shared/types";

function candidate(overrides: Partial<RoleCandidate> = {}): RoleCandidate {
  return {
    endpoint_id: "ep_1",
    canonical_model_id: "cm_a",
    provider_id: "freemodel",
    provider_model_id: "model-a",
    enabled: true,
    billing_status: "free_shared_quota",
    lifecycle_status: "ACTIVE_VERIFIED",
    endpoint_status: "qualified",
    health_status: "healthy",
    input_modalities: ["text"],
    ...overrides,
  };
}

describe("routing outcomes separate a model failure from provider exhaustion", () => {
  it("treats a missing model as a model-only failure", () => {
    const v = classifyRouteFailure({ status: 404, message: "model_not_found: no such model", errorClass: "G_model_unavailable" });
    expect(v).toMatchObject({ outcome: "model_unavailable", providerWide: false, modelGone: true, retriable: false });
  });

  it("treats a model-specific 503 as an endpoint failure that may be retried elsewhere", () => {
    const v = classifyRouteFailure({ status: 503, message: "service unavailable: high demand", errorClass: "F_provider_5xx" });
    expect(v).toMatchObject({ outcome: "model_endpoint_failed", providerWide: false, retriable: true });
  });

  it("treats a 429 as provider-wide, because the whole account is limited", () => {
    const v = classifyRouteFailure({ status: 429, message: "rate limit reached", errorClass: "C_rate_limit" });
    expect(v).toMatchObject({ outcome: "provider_rate_limited", providerWide: true });
  });

  it("treats quota exhaustion as provider-wide and final", () => {
    const v = classifyRouteFailure({ status: 402, message: "insufficient quota", errorClass: "B_quota" });
    expect(v).toMatchObject({ outcome: "provider_quota_exhausted", providerWide: true, retriable: false });
  });

  it("treats a rejected credential as provider-wide", () => {
    const v = classifyRouteFailure({ status: 401, message: "invalid api key", errorClass: "A_auth" });
    expect(v).toMatchObject({ outcome: "provider_temporarily_unavailable", providerWide: true });
  });

  it("reports a blocked paid route differently from having no free model", () => {
    expect(selectionOutcome([{ reason: "paid endpoint locked by the zero-spend policy" }])).toBe("paid_route_blocked");
    expect(selectionOutcome([{ reason: "missing input modality: image" }])).toBe("no_qualified_free_model");
  });

  it("describes every outcome", () => {
    for (const outcome of ["model_unavailable", "model_endpoint_failed", "provider_rate_limited", "provider_quota_exhausted", "provider_temporarily_unavailable", "no_qualified_free_model", "paid_route_blocked"] as const) {
      expect(describeOutcome(outcome).length).toBeGreaterThan(3);
    }
  });
});

describe("role chains respect provider boundaries and endpoint state", () => {
  const chain = ["cm_a", "cm_b", "cm_c"];
  const freemodel = candidate({ endpoint_id: "ep_fm", canonical_model_id: "cm_a", provider_id: "freemodel" });
  const freemodel2 = candidate({ endpoint_id: "ep_fm2", canonical_model_id: "cm_b", provider_id: "freemodel", provider_model_id: "model-b" });
  const gemini = candidate({ endpoint_id: "ep_g", canonical_model_id: "cm_c", provider_id: "gemini", provider_model_id: "model-c" });

  it("skips every model on an excluded provider and moves to another provider", () => {
    const result = resolveRoleRoute([freemodel, freemodel2, gemini], {
      role: "review",
      chain,
      needs: ["text"],
      excludedProviders: ["freemodel"],
    });
    expect(result.chosen?.endpoint_id).toBe("ep_g");
    expect(result.rejections.filter((r) => r.reason.includes("provider excluded"))).toHaveLength(2);
  });

  it("allows a second model on the same provider while that provider still has quota", () => {
    const result = resolveRoleRoute([freemodel, freemodel2], { role: "review", chain, needs: ["text"] });
    expect(result.chosen?.endpoint_id).toBe("ep_fm");
    const afterEndpoint = resolveRoleRoute([freemodel, freemodel2], {
      role: "review",
      chain,
      needs: ["text"],
      excluded: ["ep_fm"],
    });
    expect(afterEndpoint.chosen?.endpoint_id).toBe("ep_fm2");
  });

  it("never serves an image task from a text-only endpoint", () => {
    const result = resolveRoleRoute([freemodel], { role: "visual", chain: ["cm_a"], needs: ["image"] });
    expect(result.chosen).toBeNull();
    expect(result.rejections[0]?.reason).toContain("missing input modality");
  });

  it("rejects paid and trial endpoints even when they are the only candidates", () => {
    for (const billing of ["paid_locked", "free_trial", "unverified", "free_quota_exhausted"]) {
      const only = candidate({ billing_status: billing });
      const result = resolveRoleRoute([only], { role: "review", chain: ["cm_a"], needs: ["text"] });
      expect(result.chosen).toBeNull();
    }
  });

  it("rejects endpoints whose own state is blocked, whatever the parent model says", () => {
    for (const status of ["unverified", "unavailable", "failed", "paused", "paid_locked"]) {
      const blocked = candidate({ endpoint_status: status });
      expect(resolveRoleRoute([blocked], { role: "review", chain: ["cm_a"], needs: ["text"] }).chosen).toBeNull();
    }
    // A recent temporary failure is a cooldown, not a permanent removal: still not eligible for
    // ordinary work, but it will be probe-eligible once the bounded cooldown expires.
    const cooling = candidate({ health_status: "failed", consecutive_failures: 1, last_failure_at: new Date().toISOString() });
    const cooled = resolveRoleRoute([cooling], { role: "review", chain: ["cm_a"], needs: ["text"] });
    expect(cooled.chosen).toBeNull();
    expect(cooled.rejections[0].reason).toContain("cooldown");
  });

  it("rejects a model that is not qualified", () => {
    for (const lifecycle of ["RETIRED", "PAUSED", "UNVERIFIED"]) {
      const stale = candidate({ lifecycle_status: lifecycle });
      expect(resolveRoleRoute([stale], { role: "review", chain: ["cm_a"], needs: ["text"] }).chosen).toBeNull();
    }
  });

  it("rejects a disabled endpoint", () => {
    const disabled = candidate({ enabled: false });
    expect(resolveRoleRoute([disabled], { role: "review", chain: ["cm_a"], needs: ["text"] }).chosen).toBeNull();
  });

  it("reports an empty chain honestly instead of falling through", () => {
    const result = resolveRoleRoute([], { role: "video", chain: [], needs: ["video"] });
    expect(result.chosen).toBeNull();
    expect(result.reason).toContain("No qualified endpoint exists for video");
  });
});

describe("phase 2 role chains as written", () => {
  const sql = readFileSync("migrations/0030_role_chains_phase2.sql", "utf8");
  const chains = new Map<string, string[]>();
  for (const match of sql.matchAll(/UPDATE role_routes SET chain = '(\[.*?\])' WHERE role_key = '([a-z]+)';/g)) {
    chains.set(match[2], JSON.parse(match[1]) as string[]);
  }

  it("sets every role in the repair order", () => {
    expect(chains.get("synthesis")).toEqual(["cm_fm_claude_haiku55", "cm_fm_gpt62_astra", "cm_gemini_flash_lite", "cm_nemotron_ultra"]);
    expect(chains.get("planner")).toEqual(["cm_fm_gpt62_astra", "cm_gemini_flash_lite", "cm_nemotron_ultra"]);
    expect(chains.get("classification")).toEqual(["cm_fm_gpt6_luna", "cm_nemotron_lightning", "cm_gemini_flash_lite"]);
    expect(chains.get("research")).toEqual(["cm_gemini_flash_lite", "cm_nemotron_lightning", "cm_particle1"]);
    expect(chains.get("coding")).toEqual(["cm_gemini_flash_lite", "cm_nemotron_lightning", "cm_particle1"]);
    expect(chains.get("visual")).toEqual(["cm_gemini_flash_lite", "cm_super_vl"]);
    expect(chains.get("video")).toEqual([]);
  });

  it("keeps the unqualified and unsupported models out", () => {
    const flat = [...chains.values()].flat();
    expect(flat).not.toContain("cm_gemini_flash35");
    expect(flat).not.toContain("cm_nano_omni");
    expect(flat).not.toContain("cm_fm_deepseek_v41");
  });

  it("puts flash-lite ahead of Super VL for vision", () => {
    const visual = chains.get("visual") ?? [];
    expect(visual.indexOf("cm_gemini_flash_lite")).toBeLessThan(visual.indexOf("cm_super_vl"));
  });
});

describe("an image-bearing run always gets an image-capable task", () => {
  const analyst = {
    id: "agent_graphic",
    slug: "graphic_analyst",
    enabled: 1,
    input_modalities: ["text", "image"],
  } as unknown as AgentRecord;
  const writer = {
    id: "agent_writer",
    slug: "synthesizer",
    enabled: 1,
    input_modalities: ["text"],
  } as unknown as AgentRecord;

  const task = (agentId: string): PlanTask => ({
    key: "answer",
    title: "Answer",
    description: "answer the brief",
    agent_id: agentId,
    depends_on: [],
    required_tools: [],
    required_modalities: ["text"],
    acceptance_criteria: ["answers"],
  });

  const plan = (tasks: PlanTask[]): RunPlan => ({
    intent: "research",
    summary: "s",
    tasks,
    estimated_model_calls: tasks.length + 2,
    acceptance_criteria: [],
    needs_motion_analysis: false,
    needs_visual_analysis: false,
    notes: "",
  });

  const image = { id: "att_1", kind: "image" } as Attachment;

  it("adds a visual task when the plan has none", () => {
    const out = ensureVisualTask(plan([task(writer.id)]), [image], [analyst, writer]);
    expect(out.tasks).toHaveLength(2);
    const added = out.tasks[1];
    expect(added.agent_id).toBe(analyst.id);
    expect(added.required_modalities).toContain("image");
    expect(out.estimated_model_calls).toBe(4);
  });

  it("leaves a plan alone when it already has an image-capable task", () => {
    const before = plan([task(analyst.id)]);
    expect(ensureVisualTask(before, [image], [analyst, writer])).toBe(before);
  });

  it("leaves a plan alone when there is no image", () => {
    const before = plan([task(writer.id)]);
    expect(ensureVisualTask(before, [], [analyst, writer])).toBe(before);
  });

  it("invents nothing when no agent can take an image", () => {
    const before = plan([task(writer.id)]);
    expect(ensureVisualTask(before, [image], [writer])).toBe(before);
  });
});

describe("agents reach the chain that matches their job", () => {
  it("maps the seeded agent roles onto their routing roles", () => {
    // These three used to fall through to "research", so the planning and coding chains were inert.
    expect(roleForAgentRole("Orchestrator")).toBe("planner");
    expect(roleForAgentRole("Scoring")).toBe("review");
    expect(roleForAgentRole("Execution")).toBe("coding");
    expect(roleForAgentRole("Research")).toBe("research");
    expect(roleForAgentRole("Synthesis")).toBe("synthesis");
    expect(roleForAgentRole("Review")).toBe("review");
    expect(roleForAgentRole("Visual, keyframe and design analyst")).toBe("visual");
  });
});

