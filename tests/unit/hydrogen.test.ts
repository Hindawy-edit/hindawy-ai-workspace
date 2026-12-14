import { describe, expect, it } from "vitest";
import { assertHydrogenBudget, complexityFromPlan, hydrogenSettings, hydrogenState } from "../../src/worker/routing/hydrogen";
import { chooseRoute } from "../../src/worker/routing/select";
import type { Env } from "../../src/worker/env";
import type { AgentRecord } from "../../src/shared/types";
import { fakeDb } from "../helpers/fakeD1";

function envWith(rows: unknown[], vars: Record<string, string> = {}) {
  const { db, calls } = fakeDb((sql) => {
    if (sql.includes("COUNT(*) AS c")) return [{ c: rows.length }];
    if (sql.includes("FROM model_profiles")) return rows;
    return undefined;
  });
  return { env: { DB: db, ENVIRONMENT: "development", PROVIDER_MODE: "live", FREE_ONLY: "true", ...vars } as unknown as Env, calls };
}

const agent = (o: Partial<AgentRecord> = {}): AgentRecord =>
  ({
    id: "agt1", slug: "researcher", name: "Researcher", role: "researcher", description: "", enabled: 1,
    provider: "gemini", model_id: "gemini-4-hydrogen", fallback_models: [], system_prompt: "x".repeat(20),
    tools: [], input_modalities: ["text"], output_contract: "", temperature: 0.2, max_output_tokens: 800,
    timeout_ms: 30000, retries: 0, max_parallel: 1, daily_request_budget: 100, version: 1,
    last_health_status: null, last_health_at: null, created_at: "", updated_at: "", ...o,
  }) as AgentRecord;

describe("Hydrogen settings", () => {
  it("defaults to one call per run and cannot be configured above two", () => {
    expect(hydrogenSettings({} as Env).maxCallsPerRun).toBe(1);
    expect(hydrogenSettings({ MAX_HYDROGEN_CALLS_PER_RUN: "99" } as unknown as Env).maxCallsPerRun).toBe(2);
    expect(hydrogenSettings({ MAX_HYDROGEN_CALLS_PER_RUN: "-3" } as unknown as Env).maxCallsPerRun).toBe(0);
  });
  it("is off by default after the three-agent replacement", () => {
    expect(hydrogenSettings({} as Env).enabled).toBe(false);
    expect(hydrogenSettings({ HYDROGEN_ENABLED: "false" } as unknown as Env).enabled).toBe(false);
  });
  it("can be switched back on explicitly", () => {
    expect(hydrogenSettings({ HYDROGEN_ENABLED: "true" } as unknown as Env).enabled).toBe(true);
  });
});

describe("complexity from plan", () => {
  it("treats a single-task run as standard and a wide plan as complex", () => {
    expect(complexityFromPlan(1, "auto")).toBe("STANDARD");
    expect(complexityFromPlan(4, "auto")).toBe("COMPLEX");
    expect(complexityFromPlan(1, "full")).toBe("COMPLEX");
  });
});

describe("Hydrogen budget enforcement", () => {
  it("allows the first call in an auto-mode standard run only when supervision is justified", async () => {
    const { env } = envWith([], { HYDROGEN_ENABLED: "true" });
    const state = await hydrogenState(env, "run1", "STANDARD", "auto");
    expect(state.budget).toBe(0);
    expect(state.allowed).toBe(false);
    expect(state.reason).toContain("does not justify");
  });

  it("refuses a second call in auto mode once the single budget is spent", async () => {
    const { env } = envWith([{ id: "arun1" }], { HYDROGEN_ENABLED: "true" });
    const state = await hydrogenState(env, "run1", "COMPLEX", "auto");
    expect(state.used).toBe(1);
    expect(state.budget).toBe(1);
    expect(state.allowed).toBe(false);
  });

  it("allows a second call in full mode for a complex run and refuses a third", async () => {
    const { env } = envWith([{ id: "a" }], { MAX_HYDROGEN_CALLS_PER_RUN: "2", HYDROGEN_ENABLED: "true" });
    expect((await hydrogenState(env, "run1", "COMPLEX", "full")).allowed).toBe(true);
    const two = envWith([{ id: "a" }, { id: "b" }], { MAX_HYDROGEN_CALLS_PER_RUN: "2", HYDROGEN_ENABLED: "true" });
    expect((await hydrogenState(two.env, "run1", "COMPLEX", "full")).allowed).toBe(false);
  });

  it("throws a quota-style refusal instead of calling over budget", async () => {
    const { env } = envWith([{ id: "a" }], { HYDROGEN_ENABLED: "true" });
    await expect(assertHydrogenBudget(env, "run1", "COMPLEX", "auto")).rejects.toMatchObject({ code: "hydrogen_budget_exceeded" });
  });
});

describe("route selection against the registry", () => {
  const rows = [
    { provider: "gemini", model_id: "gemini-4-hydrogen", is_free: 1, prompt_price: 0, completion_price: 0, access_class: "unknown", input_modalities: '["text","image"]', status: "unverified", enabled: 1 },
    { provider: "openrouter", model_id: "nvidia/nemotron-3.5-super-vl:free", is_free: 1, prompt_price: 0, completion_price: 0, access_class: "free_variant", input_modalities: '["text","image"]', status: "unverified", enabled: 1 },
    { provider: "groq", model_id: "openai/gpt-oss-120b", is_free: 1, prompt_price: 0, completion_price: 0, access_class: "free_tier", input_modalities: '["text"]', status: "unverified", enabled: 1 },
  ];

  it("falls back from an unverified Hydrogen route to an eligible free model", async () => {
    const { env } = envWith(rows);
    const { choice } = await chooseRoute(env, agent());
    expect(choice?.model).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(choice?.note).toContain("fallback");
  });

  it("keeps the configured route when it is eligible", async () => {
    const { env } = envWith(rows);
    const { choice } = await chooseRoute(env, agent({ provider: "groq", model_id: "openai/gpt-oss-120b" }));
    expect(choice?.provider).toBe("groq");
  });

  it("only picks an image-capable model for an image agent", async () => {
    const { env } = envWith([rows[2], rows[1]]);
    const { choice } = await chooseRoute(env, agent({ input_modalities: ["text", "image"] }));
    expect(choice?.model).toBe("nvidia/nemotron-3.5-super-vl:free");
  });

  it("never selects a paid or disabled model", async () => {
    const { env } = envWith([
      { provider: "openrouter", model_id: "paid/model", is_free: 0, prompt_price: 0.5, completion_price: 1.5, access_class: "paid", input_modalities: '["text"]', status: "healthy", enabled: 1 },
      { provider: "groq", model_id: "openai/gpt-oss-20b", is_free: 1, prompt_price: 0, completion_price: 0, access_class: "free_tier", input_modalities: '["text"]', status: "unverified", enabled: 0 },
    ]);
    const { choice, selection } = await chooseRoute(env, agent());
    expect(choice).toBeNull();
    expect(selection.rejected.map((r) => r.reason).join(" | ")).toMatch(/not verified zero price|access class|disabled/);
  });

  it("returns quota_exhausted rather than a paid route when the free pool is spent", async () => {
    const { env } = envWith(rows);
    const { choice, selection } = await chooseRoute(env, agent({ provider: "groq", model_id: "openai/gpt-oss-120b" }), ["groq", "openrouter", "gemini"]);
    expect(choice).toBeNull();
    expect(selection.status).toBe("quota_exhausted");
  });
});
