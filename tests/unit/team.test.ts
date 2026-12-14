import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { endpointRejection, quotaBucket, requiredModalitiesFor, selectEndpoint, type EndpointCandidate } from "../../src/worker/routing/endpoints";
import { chooseEndpointRoute, getSetting, listTeam, patchEndpoint } from "../../src/worker/registry/team";
import type { Env } from "../../src/worker/env";
import type { AgentRecord } from "../../src/shared/types";
import { fakeDb } from "../helpers/fakeD1";

const ep = (o: Partial<EndpointCandidate> = {}): EndpointCandidate => ({
  endpoint_id: "ep_x",
  canonical_model_id: "cm_ultra",
  provider_id: "openrouter",
  provider_model_id: "nvidia/nemotron-3-ultra-550b-a55b:free",
  protocol: "openai-compatible",
  billing_status: "free_active",
  status: "free_active",
  enabled: 1,
  priority: 10,
  input_modalities: ["text"],
  output_modalities: ["text"],
  ...o,
});

const opts = (o: Partial<{ production: boolean; required: string[]; exhausted: string[] }> = {}) => ({
  production: false,
  required: ["text"],
  exhausted: [],
  ...o,
});

describe("canonical model with several provider endpoints", () => {
  it("groups every endpoint under one model identity", async () => {
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM canonical_models")) {
        return [{ canonical_model_id: "cm_ultra", display_name: "Nemotron 3 Ultra 550B-A55B" }];
      }
      if (sql.includes("FROM model_endpoints")) {
        return [
          { endpoint_id: "ep_nim_ultra", canonical_model_id: "cm_ultra", provider_id: "nvidia_nim_trial", provider_model_id: "nvidia/nemotron-3-ultra-550b-a55b", priority: 10, billing_status: "unverified", status: "unverified", enabled: 0, input_modalities: '["text"]', output_modalities: '["text"]' },
          { endpoint_id: "ep_or_ultra", canonical_model_id: "cm_ultra", provider_id: "openrouter", provider_model_id: "nvidia/nemotron-3-ultra-550b-a55b:free", priority: 20, billing_status: "free_active", status: "free_active", enabled: 1, input_modalities: '["text"]', output_modalities: '["text"]' },
        ];
      }
      return undefined;
    });
    const team = await listTeam({ DB: db } as unknown as Env);
    expect(team).toHaveLength(1);
    expect(team[0].model.canonical_model_id).toBe("cm_ultra");
    expect(team[0].endpoints).toHaveLength(2);
    expect(team[0].endpoints.map((e) => e.provider_id)).toEqual(["nvidia_nim_trial", "openrouter"]);
  });
});

describe("endpoint selection", () => {
  it("picks the healthy primary free endpoint", () => {
    const r = selectEndpoint([ep({ priority: 20, provider_id: "groq" }), ep({ priority: 5 })], opts());
    expect(r.chosen?.priority).toBe(5);
    expect(r.status).toBe("selected");
  });

  it("falls back to another provider when the first account is exhausted", () => {
    const r = selectEndpoint([ep({ provider_id: "openrouter", priority: 1 }), ep({ provider_id: "groq", priority: 2 })], opts({ exhausted: ["openrouter"] }));
    expect(r.chosen?.provider_id).toBe("groq");
  });

  it("blocks every OpenRouter endpoint when the shared account bucket is spent", () => {
    const candidates = [
      ep({ endpoint_id: "a", provider_model_id: "model-a:free", provider_id: "openrouter" }),
      ep({ endpoint_id: "b", provider_model_id: "model-b:free", provider_id: "openrouter" }),
    ];
    const r = selectEndpoint(candidates, opts({ exhausted: ["openrouter"] }));
    expect(r.chosen).toBeNull();
    expect(r.status).toBe("quota_exhausted");
    expect(r.rejected.every((x) => x.reason === "account quota exhausted")).toBe(true);
  });

  it("does not multiply a shared account quota across models", () => {
    expect(quotaBucket("openrouter")).toBe("openrouter");
    expect(quotaBucket("gemini")).toBe("gemini");
    expect(new Set([quotaBucket("openrouter"), quotaBucket("openrouter")]).size).toBe(1);
  });

  it("rejects a paid endpoint even when it is enabled", () => {
    expect(endpointRejection(ep({ billing_status: "paid_locked", enabled: 1 }), opts())).toMatch(/paid endpoint locked/);
  });

  it("never uses a paid endpoint as a fallback", () => {
    const r = selectEndpoint([ep({ provider_id: "openrouter", billing_status: "paid_locked" }), ep({ provider_id: "particle", billing_status: "paid_locked" })], opts());
    expect(r.chosen).toBeNull();
    expect(r.status).toBe("no_capable_endpoint");
  });

  it("rejects an unverified entitlement", () => {
    expect(endpointRejection(ep({ billing_status: "unverified", status: "unverified" }), opts())).toMatch(/not verified/);
  });

  it("blocks a trial endpoint in production but allows it in development", () => {
    const trial = ep({ provider_id: "nvidia_nim_trial", billing_status: "free_trial" });
    expect(endpointRejection(trial, opts({ production: true }))).toMatch(/trial endpoint blocked/);
    expect(endpointRejection(trial, opts({ production: false }))).toBeNull();
  });

  it("filters unsupported modalities before dispatch", () => {
    const textOnly = ep();
    expect(endpointRejection(textOnly, opts({ required: ["image"] }))).toMatch(/missing modality image/);
    expect(requiredModalitiesFor(["text", "video"])).toEqual(["video"]);
    expect(requiredModalitiesFor(["text"])).toEqual(["text"]);
  });

  it("rejects a decisions-contract endpoint for chat use", () => {
    const decider = ep({ protocol: "openrouter-decisions" });
    expect(endpointRejection(decider, opts())).toMatch(/not a chat contract/);
  });

  it("rejects a deprecated endpoint", () => {
    expect(endpointRejection(ep({ billing_status: "deprecated", status: "deprecated" }), opts())).toMatch(/deprecated/);
  });

  it("rejects a disabled endpoint", () => {
    expect(endpointRejection(ep({ enabled: 0 }), opts())).toBe("disabled");
  });
});

const agent = (o: Partial<AgentRecord> = {}): AgentRecord =>
  ({
    id: "agt1", slug: "planner", name: "Chief Planner", role: "Orchestrator", description: "", enabled: 1,
    provider: "openrouter", model_id: "nvidia/nemotron-3-ultra-550b-a55b:free", fallback_models: [],
    system_prompt: "x".repeat(20), tools: [], input_modalities: ["text"], output_contract: "json", temperature: 0.2,
    max_output_tokens: 800, timeout_ms: 30000, retries: 0, max_parallel: 1, daily_request_budget: 40, version: 1,
    last_health_status: null, last_health_at: null, created_at: "", updated_at: "",
    canonical_model_id: "cm_ultra", ...o,
  }) as AgentRecord;

describe("agent routing through endpoints", () => {
  const endpoints = [
    { endpoint_id: "ep_nim_ultra", canonical_model_id: "cm_ultra", provider_id: "nvidia_nim_trial", provider_model_id: "nvidia/nemotron-3-ultra-550b-a55b", priority: 10, billing_status: "free_active", status: "free_active", enabled: 1, input_modalities: '["text"]', output_modalities: '["text"]' },
    { endpoint_id: "ep_or_ernie", canonical_model_id: "cm_ernie55", provider_id: "openrouter", provider_model_id: "baidu/ernie-5.5-flash-preview:free", priority: 5, billing_status: "free_active", status: "free_active", enabled: 1, input_modalities: '["text"]', output_modalities: '["text"]' },
  ];

  function envWith(rows: unknown[]) {
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM model_endpoints")) return rows;
      if (sql.includes("usage_ledger")) return [];
      return undefined;
    });
    return { DB: db, ENVIRONMENT: "development", PROVIDER_MODE: "live" } as unknown as Env;
  }

  it("prefers the agent's own canonical model over a lower-priority endpoint of another model", async () => {
    const { route } = await chooseEndpointRoute(envWith(endpoints), agent());
    expect(route?.endpoint_id).toBe("ep_nim_ultra");
    expect(route?.note).toBe("canonical endpoint");
  });

  it("falls back to another model in the team when the canonical one has no eligible endpoint", async () => {
    const { route } = await chooseEndpointRoute(envWith([endpoints[1]]), agent());
    expect(route?.endpoint_id).toBe("ep_or_ernie");
    expect(route?.note).toContain("fallback");
  });

  it("returns no route when every endpoint is paid or unverified", async () => {
    const { route, selection } = await chooseEndpointRoute(
      envWith([{ ...endpoints[0], billing_status: "paid_locked", status: "paid_locked" }]),
      agent(),
    );
    expect(route).toBeNull();
    expect(selection.status).toBe("no_capable_endpoint");
  });
});

describe("endpoint policy writes", () => {
  it("refuses to mark a priced endpoint free-active", async () => {
    const { db } = fakeDb((sql) => {
      if (sql.startsWith("SELECT * FROM model_endpoints")) return [{ endpoint_id: "ep_paid", cost_in_per_m: 2, cost_out_per_m: 8 }];
      return undefined;
    });
    await expect(patchEndpoint({ DB: db } as unknown as Env, "ep_paid", { billing_status: "free_active" })).rejects.toMatchObject({
      code: "paid_endpoint_locked",
    });
  });
});

describe("secrets and consent", () => {
  it("never writes a credential value into the schema, only a secret reference", () => {
    const sql = readFileSync(new URL("../../migrations/0007_canonical_endpoints.sql", import.meta.url), "utf8");
    expect(sql).toContain("credential_secret_ref");
    expect(sql).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
    expect(sql).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(sql).not.toMatch(/Bearer\s+[A-Za-z0-9]{20,}/);
  });

  it("records the provider data consent with its real provenance", async () => {
    const { db } = fakeDb((sql) => {
      if (sql.includes("FROM workspace_settings")) return [{ value: "granted_by_change_order" }];
      return undefined;
    });
    expect(await getSetting({ DB: db } as unknown as Env, "provider_data_consent")).toBe("granted_by_change_order");
  });
});
