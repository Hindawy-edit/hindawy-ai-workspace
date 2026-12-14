import { describe, expect, it } from "vitest";
import { MAX_ATTEMPTS_PER_RUN, takeAttemptSlot } from "../../src/worker/quota";
import { MAX_CALLS_PER_RUN, RESERVED_CALLS_FOR_DELIVERY, planBatch } from "../../src/worker/agents/engine";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

function envWith(options: { changes: number; used?: number }) {
  const { db, calls } = fakeDb((sql) => {
    if (sql.includes("UPDATE workflow_runs SET provider_attempts")) return { changes: options.changes };
    if (sql.includes("SELECT provider_attempts AS n")) return [{ n: options.used ?? 1 }];
    return undefined;
  });
  return { env: { DB: db } as unknown as Env, calls };
}

describe("per-run provider attempt budget (3.5)", () => {
  it("stops the run when the attempt cap is reached, before any provider request", async () => {
    const { env, calls } = envWith({ changes: 0 });
    await expect(takeAttemptSlot(env, "run-1")).rejects.toMatchObject({ code: "quota_exhausted" });
    expect(calls.some((c) => c.sql.includes("INSERT INTO usage_ledger"))).toBe(false);
  });

  it("counts a slot for every attempt, including the ones that fail", async () => {
    const { env, calls } = envWith({ changes: 1, used: 7 });
    await expect(takeAttemptSlot(env, "run-1")).resolves.toBe(7);
    const update = calls.find((c) => c.sql.includes("UPDATE workflow_runs SET provider_attempts"));
    expect(update?.sql).toContain("provider_attempts < ?");
    expect(update?.params).toEqual(["run-1", MAX_ATTEMPTS_PER_RUN]);
  });

  it("ignores a call with no run id, such as an agent health check", async () => {
    const { env } = envWith({ changes: 1 });
    await expect(takeAttemptSlot(env, "")).resolves.toBe(0);
  });

  it("reserves room for all three delivery calls", () => {
    expect(RESERVED_CALLS_FOR_DELIVERY).toBe(3);
    expect(MAX_CALLS_PER_RUN).toBe(MAX_ATTEMPTS_PER_RUN);
    // With nothing spent, the task phase may start 4 tasks at once but never more than the budget
    // that is left after review, evaluation and synthesis.
    const plan = planBatch(10, 0);
    expect(plan.remaining).toBe(MAX_CALLS_PER_RUN - 3);
    // Once only the delivery reserve is left, no new task starts.
    expect(planBatch(10, MAX_CALLS_PER_RUN - 3).blocked).toBe(true);
  });
});
