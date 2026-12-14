import { describe, expect, it } from "vitest";
import { MockProvider, planFor } from "../../src/worker/providers/mock";
import { assertModelAllowed } from "../../src/worker/registry";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

function envWith(row: unknown, vars: Record<string, string> = {}): Env {
  const { db } = fakeDb(() => (row ? [row] : []));
  return { DB: db, FREE_ONLY: "true", PROVIDER_MODE: "live", ...vars } as unknown as Env;
}

describe("free-only enforcement", () => {
  it("allows the fixture provider without a registry lookup", async () => {
    await expect(assertModelAllowed(envWith(null), "mock", "mock/planner-v1")).resolves.toBeUndefined();
  });

  it("allows any model when FREE_ONLY is off", async () => {
    await expect(
      assertModelAllowed(envWith(null, { FREE_ONLY: "false" }), "openrouter", "paid/model"),
    ).resolves.toBeUndefined();
  });

  it("refuses a model that is not in the registry", async () => {
    await expect(assertModelAllowed(envWith(null), "openrouter", "unknown/model")).rejects.toMatchObject({
      code: "model_not_verified",
      status: 409,
    });
  });

  it("refuses a model flagged as paid", async () => {
    const row = { is_free: 0, prompt_price: 0, completion_price: 0 };
    await expect(assertModelAllowed(envWith(row), "openrouter", "some/paid")).rejects.toMatchObject({
      code: "paid_model_blocked",
      status: 402,
    });
  });

  it("refuses a free-flagged model that carries a price", async () => {
    const row = { is_free: 1, prompt_price: 0.000001, completion_price: 0 };
    await expect(assertModelAllowed(envWith(row), "openrouter", "some/model")).rejects.toMatchObject({
      code: "paid_model_blocked",
    });
  });

  it("allows a verified $0 model", async () => {
    const row = { is_free: 1, prompt_price: 0, completion_price: 0, access_class: "free_variant", enabled: 1 };
    await expect(assertModelAllowed(envWith(row), "openrouter", "vendor/model:free")).resolves.toBeUndefined();
  });

  it("refuses a zero-priced row whose access class was never established", async () => {
    const row = { is_free: 1, prompt_price: 0, completion_price: 0, access_class: "unknown", enabled: 1 };
    await expect(assertModelAllowed(envWith(row), "openrouter", "vendor/model:free")).rejects.toMatchObject({
      code: "paid_model_blocked",
    });
  });

  it("refuses a model that an operator disabled", async () => {
    const row = { is_free: 1, prompt_price: 0, completion_price: 0, access_class: "free_tier", enabled: 0 };
    await expect(assertModelAllowed(envWith(row), "groq", "openai/gpt-oss-120b")).rejects.toMatchObject({
      code: "model_disabled",
    });
  });

  it("refuses a trial-only model in production but allows it in development", async () => {
    const row = { is_free: 1, prompt_price: 0, completion_price: 0, access_class: "trial_only", enabled: 1 };
    await expect(
      assertModelAllowed(envWith(row, { ENVIRONMENT: "production" }), "nvidia_nim_trial", "nvidia/x"),
    ).rejects.toMatchObject({ code: "trial_only_blocked" });
    await expect(
      assertModelAllowed(envWith(row, { ENVIRONMENT: "development" }), "nvidia_nim_trial", "nvidia/x"),
    ).resolves.toBeUndefined();
  });
});

describe("fixture provider", () => {
  it("is configured and lists only zero-priced models", async () => {
    const provider = new MockProvider();
    expect(provider.isConfigured()).toBe(true);
    const models = await provider.listModels();
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model.promptPrice).toBe(0);
      expect(model.completionPrice).toBe(0);
    }
  });

  it("returns the same text for the same request", async () => {
    const provider = new MockProvider();
    const req = {
      model: "mock/planner-v1",
      messages: [{ role: "user" as const, content: "Visual direction for a poster" }],
      agentSlug: "synthesizer",
      fixture: { brief: "Visual direction for a poster", mode: "creative" },
    };
    const a = await provider.chat(req);
    const b = await provider.chat(req);
    expect(a.text).toBe(b.text);
    expect(a.usage.prompt).toBe(b.usage.prompt);
    expect(a.provider).toBe("mock");
  });

  it("labels fixture output so it cannot pass as a live model answer", async () => {
    const provider = new MockProvider();
    const result = await provider.chat({
      model: "mock/planner-v1",
      messages: [{ role: "user", content: "hello" }],
      agentSlug: "synthesizer",
      fixture: { brief: "hello", mode: "auto" },
    });
    expect(result.text.toLowerCase()).toContain("fixture");
  });

  it("returns a planner JSON payload that satisfies the plan contract", () => {
    const payload = planFor("Motion direction for a watch film", "motion");
    expect(typeof payload.intent).toBe("string");
    const tasks = payload.tasks as { key: string; agent_id: string; depends_on: string[] }[];
    expect(Array.isArray(tasks)).toBe(true);
    expect(tasks.length).toBeGreaterThan(1);
    const keys = new Set(tasks.map((t) => t.key));
    for (const task of tasks) {
      for (const dep of task.depends_on) expect(keys.has(dep)).toBe(true);
    }
  });
});
