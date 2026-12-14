import { describe, expect, it } from "vitest";
import { recordAttempt } from "../../src/worker/agents/call";
import { usageSnapshot } from "../../src/worker/quota";
import { attemptUsageFrom, normalizeUsage } from "../../src/worker/providers/usage";
import { fakeDb } from "../helpers/fakeD1";
import type { Env } from "../../src/worker/env";

/** Index of each provider_attempts column inside the bound parameter list. */
const COL = {
  attemptNumber: 5,
  provider: 6,
  model: 7,
  tokensPrompt: 12,
  tokensCompletion: 13,
  status: 17,
  usageSource: 29,
  usageRaw: 30,
  usageTotal: 31,
  cacheRead: 32,
  cacheCreation: 33,
  breakdown: 34,
  requestId: 35,
} as const;

function envWithDb() {
  const { db, calls } = fakeDb(() => undefined);
  return { env: { DB: db } as unknown as Env, calls };
}

function attemptInput(overrides: Record<string, unknown> = {}) {
  return {
    runId: "run_1",
    taskId: null,
    agentRunId: "arun_1",
    agentId: "agent_1",
    attempt: 1,
    route: { provider: "freemodel", model: "claude-haiku-5.5" },
    status: "success",
    retryDecision: "stop",
    failoverReason: null,
    ...overrides,
  } as Parameters<typeof recordAttempt>[1];
}

function attemptInserts(calls: { sql: string; params: unknown[] }[]) {
  return calls.filter((c) => c.sql.includes("INSERT INTO provider_attempts"));
}

describe("attempt-level accounting", () => {
  it("writes exactly one row for one successful attempt, with the provider's numbers", async () => {
    const { env, calls } = envWithDb();
    const usage = normalizeUsage({
      prompt_tokens: 120,
      completion_tokens: 30,
      total_tokens: 150,
      prompt_tokens_details: { cached_tokens: 100 },
    });
    await recordAttempt(env, attemptInput({ usage, requestId: "req_abc", usageRaw: JSON.stringify({ prompt_tokens: 120 }) }));
    const inserts = attemptInserts(calls);
    expect(inserts).toHaveLength(1);
    const p = inserts[0].params;
    expect(p[COL.tokensPrompt]).toBe(120);
    expect(p[COL.tokensCompletion]).toBe(30);
    expect(p[COL.usageTotal]).toBe(150);
    expect(p[COL.cacheRead]).toBe(100);
    expect(p[COL.breakdown]).toBe("complete");
    expect(p[COL.usageSource]).toBe("provider");
    expect(p[COL.requestId]).toBe("req_abc");
    expect(String(p[COL.usageRaw])).toContain("prompt_tokens");
  });

  it("binds exactly as many values as the statement has placeholders", async () => {
    const { env, calls } = envWithDb();
    await recordAttempt(env, attemptInput({ usage: normalizeUsage({ prompt_tokens: 1, completion_tokens: 2 }) }));
    const insert = attemptInserts(calls)[0];
    const placeholders = (insert.sql.match(/\?/g) ?? []).length;
    expect(insert.params).toHaveLength(placeholders);
  });

  it("records a failed attempt instead of dropping it, with no invented tokens", async () => {
    const { env, calls } = envWithDb();
    await recordAttempt(env, attemptInput({ status: "failed", httpStatus: 429, errorClass: "C_rate_limit", retryDecision: "retry" }));
    const insert = attemptInserts(calls)[0];
    expect(insert.params[COL.status]).toBe("failed");
    expect(insert.params[COL.tokensPrompt]).toBe(0);
    expect(insert.params[COL.tokensCompletion]).toBe(0);
    expect(insert.params[COL.breakdown]).toBeNull();
    expect(insert.params[COL.usageSource]).toBe("none");
  });

  it("keeps a retry as its own row with its own numbers", async () => {
    const { env, calls } = envWithDb();
    await recordAttempt(env, attemptInput({ status: "failed", retryDecision: "retry" }));
    await recordAttempt(
      env,
      attemptInput({ attempt: 2, usage: normalizeUsage({ prompt_tokens: 90, completion_tokens: 10 }) }),
    );
    const inserts = attemptInserts(calls);
    expect(inserts).toHaveLength(2);
    expect(inserts[0].params[COL.attemptNumber]).toBe(1);
    expect(inserts[1].params[COL.attemptNumber]).toBe(2);
    expect(inserts[0].params[COL.tokensPrompt]).toBe(0);
    expect(inserts[1].params[COL.tokensPrompt]).toBe(90);
  });

  it("never writes a token total into another table", async () => {
    const { env, calls } = envWithDb();
    await recordAttempt(env, attemptInput({ usage: normalizeUsage({ prompt_tokens: 5, completion_tokens: 6 }) }));
    for (const call of calls) {
      expect(call.sql).not.toContain("usage_ledger");
      expect(call.sql).not.toContain("agent_runs");
    }
  });

  it("panel counts requests and never sums tokens across tables", async () => {
    const { db, calls } = fakeDb((sql) => (sql.includes("COUNT(*)") ? [{ provider: "freemodel", c: 3 }] : []));
    const env = { DB: db } as unknown as Env;
    const rows = await usageSnapshot(env);
    const freemodel = rows.find((r) => r.provider === "freemodel");
    expect(freemodel?.usedToday).toBe(3);
    expect(Object.keys(freemodel ?? {})).not.toContain("tokens_prompt");
    for (const call of calls) {
      expect(call.sql).toContain("COUNT(*)");
      expect(call.sql.toUpperCase()).not.toContain("SUM(");
    }
  });

  // The defect this guards: a Gemini answer was written as tokens 0 / 0 with usage_source "estimated"
  // while its own usage object, holding 119 and 29, sat unread in usage_raw on the same row.
  it("writes a Gemini answer as provider-reported with the provider's own numbers", async () => {
    const { env, calls } = envWithDb();
    const usage = attemptUsageFrom({
      prompt: 119,
      completion: 29,
      raw: { promptTokenCount: 119, candidatesTokenCount: 29, totalTokenCount: 148 },
    });
    await recordAttempt(
      env,
      attemptInput({
        route: { provider: "gemini", model: "gemini-3.5-flash-lite" },
        usage,
        usageRaw: JSON.stringify({ promptTokenCount: 119, candidatesTokenCount: 29, totalTokenCount: 148 }),
      }),
    );
    const inserts = attemptInserts(calls);
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params[COL.tokensPrompt]).toBe(119);
    expect(inserts[0].params[COL.tokensCompletion]).toBe(29);
    expect(inserts[0].params[COL.usageSource]).toBe("provider");
    expect(inserts[0].params[COL.usageTotal]).toBe(148);
    expect(inserts[0].params[COL.breakdown]).toBe("complete");
  });
});
