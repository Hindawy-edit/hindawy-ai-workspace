import { describe, expect, it } from "vitest";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";
import {
  MAX_CALLS_PER_RUN,
  RESERVED_CALLS_FOR_DELIVERY,
  planBatch,
  runCallCount,
} from "../../src/worker/agents/engine";

const TASK_BUDGET = MAX_CALLS_PER_RUN - RESERVED_CALLS_FOR_DELIVERY;

describe("planBatch", () => {
  it("never plans more tasks than the concurrency limit", () => {
    expect(planBatch(9, 0, { concurrency: 4 }).size).toBe(4);
  });

  it("counts attempts already spent, not tasks", () => {
    expect(planBatch(4, TASK_BUDGET - 1).size).toBe(1);
  });

  it("stops the task phase once its budget is spent, leaving delivery its reserved calls", () => {
    const exhausted = planBatch(4, TASK_BUDGET);
    expect(exhausted.blocked).toBe(true);
    expect(exhausted.size).toBe(0);
    expect(TASK_BUDGET + RESERVED_CALLS_FOR_DELIVERY).toBe(MAX_CALLS_PER_RUN);
  });

  it("keeps blocking when a run has overspent its budget", () => {
    expect(planBatch(4, MAX_CALLS_PER_RUN + 3).blocked).toBe(true);
  });

  it("is limited by the tasks that are ready", () => {
    expect(planBatch(1, 0, { concurrency: 4 }).size).toBe(1);
  });
});

describe("runCallCount", () => {
  it("counts every attempt in the usage ledger, including failed ones", async () => {
    const fake = fakeDb((sql) => {
      if (sql.includes("count(*)") && sql.includes("usage_ledger")) return [{ n: 7 }];
      return [];
    });
    expect(await runCallCount({ DB: fake.db } as unknown as Env, "run_1")).toBe(7);
    expect(fake.calls[0].sql).toContain("WHERE run_id = ?");
    expect(fake.calls[0].params).toEqual(["run_1"]);
  });

  it("returns zero when the run has made no calls", async () => {
    const fake = fakeDb(() => []);
    expect(await runCallCount({ DB: fake.db } as unknown as Env, "run_1")).toBe(0);
  });
});
