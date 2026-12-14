import { describe, expect, it } from "vitest";
import { FREE_ONLY_POLICY, estimateComplexity, hydrogenBudget, selectModel, eligibility, type RoutableModel } from "../../src/worker/routing/policy";
import { PROVIDER_LIMITS, reserveCall } from "../../src/worker/quota";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

const on = { enabled: true, maxCallsPerRun: 1 };
const m = (o: Partial<RoutableModel>): RoutableModel => ({
  provider: "openrouter", model_id: "x:free", is_free: 1, prompt_price: 0, completion_price: 0,
  access_class: "free_variant", input_modalities: ["text"], status: "healthy", ...o,
});

describe("zero-spend policy", () => {
  it("is locked to zero spend", () => {
    expect(FREE_ONLY_POLICY.maxSpendUsd).toBe(0);
    expect(FREE_ONLY_POLICY.allowPaidModels).toBe(false);
    expect(FREE_ONLY_POLICY.paidFallback).toBe(false);
  });
  it("rejects paid and unknown-priced models", () => {
    expect(eligibility(m({ is_free: 0, prompt_price: 1 }), { production: false })).toBeTruthy();
    expect(eligibility(m({ access_class: "unknown" }), { production: false })).toBeTruthy();
    expect(eligibility(m({}), { production: false })).toBeNull();
  });
  it("blocks trial-only NVIDIA in production but allows it in benchmarks", () => {
    const t = m({ provider: "nvidia_nim_trial", access_class: "trial_only" });
    expect(eligibility(t, { production: true })).toMatch(/trial/);
    expect(eligibility(t, { production: false })).toBeNull();
  });
});

describe("Hydrogen call budget", () => {
  it("is zero for trivial tasks", () => {
    expect(estimateComplexity("explain CSS grid")).toBe("TRIVIAL");
    expect(hydrogenBudget("TRIVIAL", "auto", on)).toBe(0);
  });
  it("is zero for standard tasks unless supervision is requested", () => {
    expect(hydrogenBudget("STANDARD", "auto", on)).toBe(0);
    expect(hydrogenBudget("STANDARD", "auto", on, true)).toBe(1);
  });
  it("is at most one in auto mode and two in full mode", () => {
    expect(hydrogenBudget("COMPLEX", "auto", { enabled: true, maxCallsPerRun: 2 })).toBe(1);
    expect(hydrogenBudget("CRITICAL", "full", { enabled: true, maxCallsPerRun: 2 })).toBe(2);
  });
  it("never exceeds the hard maximum of two", () => {
    expect(hydrogenBudget("CRITICAL", "full", { enabled: true, maxCallsPerRun: 99 })).toBe(2);
  });
  it("is zero when disabled", () => {
    expect(hydrogenBudget("CRITICAL", "full", { enabled: false, maxCallsPerRun: 2 })).toBe(0);
  });
});

describe("capability-aware selection", () => {
  it("routes images only to image-capable models", () => {
    const r = selectModel({ candidates: [m({ model_id: "a" }), m({ model_id: "b", input_modalities: ["text", "image"] })], required: ["image"], production: false });
    expect(r.chosen?.model_id).toBe("b");
  });
  it("routes video and audio only to models that list them", () => {
    const c = [m({ model_id: "a", input_modalities: ["text", "image"] })];
    expect(selectModel({ candidates: c, required: ["video"], production: false }).status).toBe("no_capable_model");
    expect(selectModel({ candidates: c, required: ["audio"], production: false }).chosen).toBeNull();
  });
  it("never uses embedding or rerank models as chat generators", () => {
    const c = [m({ model_id: "nvidia/nemotron-3.5-embed-1b:free" }), m({ model_id: "nvidia/nemotron-3.5-rerank-8b:free" })];
    expect(selectModel({ candidates: c, required: ["text"], production: false }).chosen).toBeNull();
  });
  it("reports quota exhaustion instead of falling to a paid model", () => {
    const c = [m({ model_id: "a" }), m({ provider: "groq", model_id: "paid", is_free: 0, prompt_price: 2 })];
    const r = selectModel({ candidates: c, required: ["text"], production: false, exhausted: ["openrouter"] });
    expect(r.status).toBe("quota_exhausted");
    expect(r.chosen).toBeNull();
  });
  it("falls through to the next eligible provider", () => {
    const c = [m({ model_id: "a" }), m({ provider: "groq", model_id: "g", access_class: "free_tier" })];
    expect(selectModel({ candidates: c, required: ["text"], production: false, exhausted: ["openrouter"] }).chosen?.provider).toBe("groq");
  });
});

describe("soft caps and provider budgets", () => {
  /**
   * A fake pool that already used `day` requests today. reserveCall writes the applicable cap into
   * the bucket row first, so the fake reads it from there and answers the conditional update the
   * way D1 would: no matching row once the cap is reached.
   */
  function envAt(day: number) {
    const caps = new Map<string, number | null>();
    const { db } = fakeDb((sql, params) => {
      const text = sql.replace(/\s+/g, " ").trim();
      if (text.startsWith("UPDATE quota_buckets SET cap =")) {
        caps.set([params[2], params[3], params[4]].join("|"), params[0] as number | null);
        return undefined;
      }
      if (text.startsWith("UPDATE quota_buckets SET reserved = reserved + ?")) {
        const cap = caps.get([params[2], params[3], params[4]].join("|")) ?? null;
        if (cap === null) return { changes: 1 };
        const used = params[4] === "day" ? day : 0;
        return used >= cap ? { changes: 0 } : { changes: 1 };
      }
      if (sql.includes("COUNT(*) AS c")) return [{ c: sql.includes("day = ?") ? day : 0 }];
      return undefined;
    });
    return { DB: db } as unknown as Env;
  }
  it("stops ordinary OpenRouter calls at the 35 soft cap", async () => {
    await expect(reserveCall(envAt(35), "openrouter", "x:free", null)).rejects.toMatchObject({ code: "quota_exhausted" });
  });
  it("keeps the last 15 for critical calls", async () => {
    await expect(reserveCall(envAt(35), "openrouter", "x:free", null, { critical: true })).resolves.toBeTruthy();
    await expect(reserveCall(envAt(50), "openrouter", "x:free", null, { critical: true })).rejects.toMatchObject({ code: "quota_exhausted" });
  });
  it("records Groq token caps and Cloudflare Neuron budget as their own units", () => {
    expect(PROVIDER_LIMITS.groq.tokensPerDay).toBe(150000);
    expect(PROVIDER_LIMITS.groq.tokensPerMinute).toBe(6000);
    expect(PROVIDER_LIMITS.cloudflare.unitsPerDay).toBe(7500);
    expect(PROVIDER_LIMITS.cloudflare.unitName).toBe("neurons");
  });
  it("has a policy for the isolated NVIDIA trial provider", () => {
    expect(PROVIDER_LIMITS.nvidia_nim_trial).toBeTruthy();
  });
});
