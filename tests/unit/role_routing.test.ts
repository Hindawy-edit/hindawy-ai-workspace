import { describe, expect, it } from "vitest";
import { resolveRoleRoute, roleForAgentRole, type RoleCandidate } from "../../src/worker/routing/roles";

function candidate(overrides: Partial<RoleCandidate> & { endpoint_id: string; canonical_model_id: string }): RoleCandidate {
  return {
    provider_id: "freemodel",
    provider_model_id: overrides.canonical_model_id,
    enabled: true,
    billing_status: "free",
    lifecycle_status: "ACTIVE_VERIFIED",
    endpoint_status: "qualified",
    input_modalities: ["text"],
    ...overrides,
  };
}

const astra = candidate({ endpoint_id: "ep_astra", canonical_model_id: "cm_fm_gpt62_astra", latency_ms: 2400 });
const deepseek = candidate({ endpoint_id: "ep_deepseek", canonical_model_id: "cm_fm_deepseek_v41", latency_ms: 3000 });
const gemini = candidate({ endpoint_id: "ep_gemini", canonical_model_id: "cm_gemini_flash_lite", provider_id: "gemini", billing_status: "free_active" });
const pooled = candidate({ endpoint_id: "ep_pooled", canonical_model_id: "cm_fm_deepseek_v41", billing_status: "free_shared_quota" });

describe("role routing", () => {
  it("takes the first eligible model on the role chain", () => {
    const out = resolveRoleRoute([astra, deepseek, gemini], { role: "planner", chain: ["cm_fm_gpt62_astra", "cm_fm_deepseek_v41"], needs: ["text"] });
    expect(out.chosen?.endpoint_id).toBe("ep_astra");
  });

  it("moves down the chain when the first endpoint is excluded, and never outside the chain", () => {
    const out = resolveRoleRoute([astra, deepseek, gemini], {
      role: "planner",
      chain: ["cm_fm_gpt62_astra", "cm_fm_deepseek_v41"],
      needs: ["text"],
      excluded: ["ep_astra"],
    });
    expect(out.chosen?.endpoint_id).toBe("ep_deepseek");
    expect(out.rejections.some((r) => r.endpoint_id === "ep_astra" && /excluded/.test(r.reason))).toBe(true);
  });

  it("never selects an enabled model that is not on the chain", () => {
    const out = resolveRoleRoute([astra, deepseek, gemini], {
      role: "synthesis",
      chain: ["cm_fm_deepseek_v41"],
      needs: ["text"],
      excluded: ["ep_deepseek"],
    });
    expect(out.chosen).toBeNull();
    expect(out.reason).toContain("Every model");
  });

  it("refuses a paid endpoint and a retired model", () => {
    const paid = candidate({ endpoint_id: "ep_paid", canonical_model_id: "cm_fm_gpt62_astra", billing_status: "paid" });
    const retired = candidate({ endpoint_id: "ep_retired", canonical_model_id: "cm_fm_deepseek_v41", lifecycle_status: "RETIRED" });
    const out = resolveRoleRoute([paid, retired], { role: "planner", chain: ["cm_fm_gpt62_astra", "cm_fm_deepseek_v41"], needs: ["text"] });
    expect(out.chosen).toBeNull();
    expect(out.rejections.map((r) => r.reason)).toEqual(expect.arrayContaining(["billing status paid", "model retired"]));
  });

  it("never gives an image task to a text-only model", () => {
    const vision = candidate({ endpoint_id: "ep_vl", canonical_model_id: "cm_super_vl", input_modalities: ["text", "image"] });
    const out = resolveRoleRoute([astra, vision], { role: "visual", chain: ["cm_fm_gpt62_astra", "cm_super_vl"], needs: ["text", "image"] });
    expect(out.chosen?.endpoint_id).toBe("ep_vl");
    expect(out.rejections.some((r) => /missing input modality: image/.test(r.reason))).toBe(true);
  });

  it("reports an empty chain instead of inventing a fallback", () => {
    const out = resolveRoleRoute([astra], { role: "audio", chain: [], needs: ["text", "audio"] });
    expect(out.chosen).toBeNull();
    expect(out.reason).toContain("No qualified endpoint");
  });

  it("skips an endpoint whose circuit is open", () => {
    const open = { ...astra, circuit_open: true };
    const out = resolveRoleRoute([open, deepseek], { role: "planner", chain: ["cm_fm_gpt62_astra", "cm_fm_deepseek_v41"], needs: ["text"] });
    expect(out.chosen?.endpoint_id).toBe("ep_deepseek");
    expect(out.rejections.some((r) => r.reason === "endpoint paused by the breaker")).toBe(true);
  });

  it("accepts every free billing kind and nothing else", () => {
    const out = resolveRoleRoute([pooled, gemini], { role: "research", chain: ["cm_fm_deepseek_v41", "cm_gemini_flash_lite"], needs: ["text"] });
    expect(out.chosen?.endpoint_id).toBe("ep_pooled");
    const paidOnly = resolveRoleRoute([{ ...pooled, billing_status: "paid" }], { role: "research", chain: ["cm_fm_deepseek_v41"], needs: ["text"] });
    expect(paidOnly.chosen).toBeNull();
  });

  it("skips a provider whose daily cap is spent instead of trying it", () => {
    const out = resolveRoleRoute([astra, deepseek], {
      role: "planner",
      chain: ["cm_fm_gpt62_astra", "cm_fm_deepseek_v41"],
      needs: ["text"],
      exhaustedProviders: { freemodel: "used 60 of 60 for today" },
    });
    expect(out.chosen).toBeNull();
    expect(out.rejections.every((r) => /provider daily cap spent/.test(r.reason))).toBe(true);
  });

  it("maps agent roles onto routing roles", () => {
    expect(roleForAgentRole("reviewer")).toBe("review");
    expect(roleForAgentRole("quality evaluator")).toBe("review");
    expect(roleForAgentRole("planner")).toBe("planner");
    expect(roleForAgentRole("visual")).toBe("visual");
    expect(roleForAgentRole("motion analyst")).toBe("video");
    expect(roleForAgentRole("general researcher")).toBe("research");
  });
});
