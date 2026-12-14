import { describe, expect, it } from "vitest";
import { parseVerdict } from "../../src/worker/agents/deliver";
import { FREE_BILLING_STATUSES, resolveRoleRoute, type RoleCandidate } from "../../src/worker/routing/roles";

describe("reviewer verdict parsing", () => {
  it("reads an explicit pass", () => {
    expect(parseVerdict("Verdict: pass\n1. nothing to fix")).toBe("pass");
    expect(parseVerdict("VERDICT: PASS")).toBe("pass");
  });

  it("reads an explicit revise", () => {
    expect(parseVerdict("Verdict: revise\n1. the second claim has no source")).toBe("revise");
  });

  it("does not turn an empty answer into a pass", () => {
    expect(parseVerdict("")).toBe("skipped");
    expect(parseVerdict("   \n\t ")).toBe("skipped");
  });

  it("does not turn a JSON blob into a pass", () => {
    expect(parseVerdict('{"score": 8, "notes": "good work"}')).toBe("skipped");
  });

  it("does not turn a refusal into a pass", () => {
    expect(parseVerdict("I cannot review this work.")).toBe("skipped");
    expect(parseVerdict("Unable to comply with this request.")).toBe("skipped");
  });

  it("still prefers revise when an answer mentions both words", () => {
    expect(parseVerdict("Verdict: revise. Do not answer Verdict: pass until fixed.")).toBe("revise");
  });
});

describe("free_trial is never routable", () => {
  const base = {
    canonical_model_id: "cm_x",
    provider_id: "p",
    provider_model_id: "m",
    enabled: true,
    lifecycle_status: "ACTIVE",
    endpoint_status: "active",
    input_modalities: ["text"],
  };

  it("is absent from the free billing statuses", () => {
    expect(FREE_BILLING_STATUSES.has("free_trial")).toBe(false);
    expect(FREE_BILLING_STATUSES.has("free_active")).toBe(true);
  });

  it("is rejected by the role router while a free endpoint is still chosen", () => {
    const trial: RoleCandidate = { ...base, endpoint_id: "ep_trial", billing_status: "free_trial" };
    const free: RoleCandidate = { ...base, endpoint_id: "ep_free", billing_status: "free_active" };
    const onlyTrial = resolveRoleRoute([trial], { role: "planner", chain: ["cm_x"], needs: ["text"] });
    expect(onlyTrial.chosen).toBeNull();
    expect(onlyTrial.rejections[0]?.reason).toContain("billing status free_trial");
    const withFree = resolveRoleRoute([trial, free], { role: "planner", chain: ["cm_x"], needs: ["text"] });
    expect(withFree.chosen?.endpoint_id).toBe("ep_free");
  });
});
