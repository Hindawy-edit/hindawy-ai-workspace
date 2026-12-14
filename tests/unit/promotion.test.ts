import { describe, expect, it } from "vitest";
import { promotedStatusFor, testEndpoint } from "../../src/worker/registry/team";
import type { Env } from "../../src/worker/env";

/**
 * A passing endpoint test must leave the endpoint routable. Verified-but-disabled is a dead end,
 * so promotion and enabling happen in the same update.
 */
function envWith(row: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const db = {
    prepare(sql: string) {
      const stmt = {
        _p: [] as unknown[],
        bind(...p: unknown[]) {
          stmt._p = p;
          return stmt;
        },
        async first() {
          if (sql.includes("FROM model_endpoints")) return row;
          return null;
        },
        async all() {
          if (sql.includes("FROM model_endpoints")) return { results: [row] };
          return { results: [] };
        },
        async run() {
          writes.push({ sql, params: stmt._p });
          return { success: true, results: [] };
        },
      };
      return stmt;
    },
  };
  const env = {
    DB: db,
    PROVIDER_MODE: "live",
    ENVIRONMENT: "production",
    APP_NAME: "t",
    AUTH_MODE: "dev",
    FREE_ONLY: "true",
    ASSETS: { fetch: async () => new Response("") },
    RUN_ROOM: {},
    RUN_WORKFLOW: {},
    ...extra,
  } as unknown as Env;
  return { env, writes };
}

const baseRow = {
  endpoint_id: "ep_test",
  canonical_model_id: "cm_test",
  provider_id: "mock",
  provider_model_id: "mock-model",
  protocol: "openai-compatible",
  billing_status: "unverified",
  status: "unverified",
  enabled: 0,
  priority: 10,
  input_modalities: '["text"]',
  output_modalities: '["text"]',
  cost_in_per_m: 0,
  cost_out_per_m: 0,
};

describe("endpoint promotion", () => {
  it("enables a free endpoint when its live test passes", async () => {
    const { env, writes } = envWith({ ...baseRow });
    const result = await testEndpoint(env, "ep_test");
    expect(result.status).toBe("passed");
    const update = writes.find((w) => w.sql.includes("UPDATE model_endpoints"));
    expect(update).toBeTruthy();
    expect(update?.sql).toContain("enabled = ?");
    expect(update?.params).toContain("free_active");
    expect(update?.params).toContain(1);
  });

  it("keeps a priced endpoint locked and disabled even when it answers", async () => {
    const { env, writes } = envWith({ ...baseRow, cost_in_per_m: 0.5, cost_out_per_m: 1.5 });
    const result = await testEndpoint(env, "ep_test");
    expect(result.status).toBe("passed");
    const update = writes.find((w) => w.sql.includes("UPDATE model_endpoints"));
    expect(update?.params).toContain("paid_locked");
    expect(update?.params).not.toContain("free_active");
    expect(update?.params).toContain(0);
  });

  it("classifies a Workers AI endpoint as shared-quota, not free_active", () => {
    expect(promotedStatusFor({ provider_id: "cloudflare", cost_in_per_m: 0, cost_out_per_m: 0 })).toEqual({
      status: "free_shared_quota",
      enabled: 1,
    });
    expect(promotedStatusFor({ provider_id: "openrouter", cost_in_per_m: 0, cost_out_per_m: 0 })).toEqual({
      status: "free_active",
      enabled: 1,
    });
    expect(promotedStatusFor({ provider_id: "groq", cost_in_per_m: 0.59, cost_out_per_m: 0.79 })).toEqual({
      status: "paid_locked",
      enabled: 0,
    });
  });
});
