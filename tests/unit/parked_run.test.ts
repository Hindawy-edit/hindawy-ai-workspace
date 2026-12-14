import { describe, expect, it } from "vitest";
import type { Env } from "../../src/worker/env";
import { dispatchNextWaitingRun } from "../../src/worker/agents/deliver";

interface Call {
  sql: string;
  args: unknown[];
}

function fakeEnv(calls: Call[], createRun: () => Promise<unknown>): Env {
  const prepare = (sql: string) => {
    const self = {
      bind(...args: unknown[]) {
        calls.push({ sql, args });
        return self;
      },
      async first() {
        if (sql.includes("RETURNING event_seq")) return { event_seq: 3 };
        if (sql.includes("status = 'waiting'")) return { id: "run_parked" };
        return null;
      },
      async all() {
        if (sql.includes("status = 'waiting'")) return { results: [{ id: "run_parked" }] };
        if (sql.includes("RETURNING event_seq")) return { results: [{ event_seq: 3 }] };
        return { results: [] };
      },
      async run() {
        return { success: true, meta: {} };
      },
    };
    return self;
  };
  return {
    DB: { prepare },
    EVENTS: { idFromName: () => "id", get: () => ({ fetch: async () => new Response("ok") }) },
    RUN_WORKFLOW: { create: createRun },
    ORCHESTRATOR: "workflow",
    ENVIRONMENT: "production",
  } as unknown as Env;
}

describe("dispatchNextWaitingRun", () => {
  it("starts the parked run when the workflow is created", async () => {
    const calls: Call[] = [];
    const started = await dispatchNextWaitingRun(fakeEnv(calls, async () => ({ id: "wf" })), "cnv_1");
    expect(started).toBe("run_parked");
    const queued = calls.find((c) => c.sql.includes("SET status = 'queued'"));
    expect(queued?.args).toContain("run_parked");
    expect(calls.some((c) => c.sql.includes("SET status = 'failed'"))).toBe(false);
  });

  it("marks the run failed and stores the error when the workflow cannot be created", async () => {
    const calls: Call[] = [];
    const started = await dispatchNextWaitingRun(
      fakeEnv(calls, async () => {
        throw new Error("workflow service unavailable");
      }),
      "cnv_1",
    );
    expect(started).toBeNull();
    const failed = calls.find((c) => c.sql.includes("SET status = 'failed'"));
    expect(failed).toBeTruthy();
    expect(String(failed?.args[0])).toContain("workflow service unavailable");
    expect(String(failed?.args[0])).toContain("could not start the parked run");
    expect(failed?.args).toContain("run_parked");
    const event = calls.find((c) => c.sql.includes("INSERT INTO agent_events"));
    expect(event?.args).toContain("run.failed");
  });

  it("returns null when no run is parked", async () => {
    const calls: Call[] = [];
    const env = fakeEnv(calls, async () => ({ id: "wf" }));
    const started = await dispatchNextWaitingRun(
      { ...env, DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }) }) }) } } as unknown as Env,
      "cnv_1",
    );
    expect(started).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
