import { describe, expect, it } from "vitest";
import type { Env } from "../../src/worker/env";
import { markRunFailed } from "../../src/worker/workflows/run";

interface Call {
  sql: string;
  args: unknown[];
}

function fakeEnv(calls: Call[]): Env {
  const stmt = (sql: string) => {
    const self = {
      bind(...args: unknown[]) {
        calls.push({ sql, args });
        return self;
      },
      async run() {
        return { success: true, meta: {} };
      },
      async first() {
        if (sql.includes("RETURNING event_seq")) return { event_seq: 7 };
        if (sql.includes("SELECT conversation_id")) return { conversation_id: "cnv_test" };
        return null;
      },
    };
    return self;
  };
  return {
    DB: { prepare: stmt },
    EVENTS: {
      idFromName: () => "id",
      get: () => ({ fetch: async () => new Response("ok") }),
    },
  } as unknown as Env;
}

describe("markRunFailed", () => {
  it("marks the run failed and clears tasks left queued or running", async () => {
    const calls: Call[] = [];
    await markRunFailed(fakeEnv(calls), "run_test", "OpenRouter 404: model unavailable for free");

    const runUpdate = calls.find((c) => c.sql.includes("UPDATE workflow_runs SET status = 'failed'"));
    expect(runUpdate).toBeTruthy();
    expect(String(runUpdate?.args[0])).toContain("OpenRouter 404: model unavailable for free");

    const taskUpdate = calls.find((c) => c.sql.includes("UPDATE tasks SET status = 'failed'"));
    expect(taskUpdate).toBeTruthy();

    const eventInsert = calls.find((c) => c.sql.includes("INSERT INTO agent_events"));
    expect(eventInsert).toBeTruthy();
    expect(eventInsert?.args).toContain("run.failed");
  });

  it("truncates a very long provider message instead of writing an unbounded error", async () => {
    const calls: Call[] = [];
    await markRunFailed(fakeEnv(calls), "run_test", "x".repeat(2000));
    const runUpdate = calls.find((c) => c.sql.includes("UPDATE workflow_runs SET status = 'failed'"));
    expect(String(runUpdate?.args[0]).length).toBeLessThanOrEqual(400);
  });

  it("never throws when the database write fails", async () => {
    const broken = {
      DB: {
        prepare: () => {
          throw new Error("D1 unavailable");
        },
      },
    } as unknown as Env;
    await expect(markRunFailed(broken, "run_test", "boom")).resolves.toBeUndefined();
  });
});
