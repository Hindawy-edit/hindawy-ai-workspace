import { describe, expect, it } from "vitest";
import { audit, emitEvent, listEvents } from "../../src/worker/events";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

function envWith(state: { seq: number; published: unknown[] }) {
  const { db, calls } = fakeDb((sql, params) => {
    if (sql.includes("UPDATE workflow_runs SET event_seq")) {
      state.seq += 1;
      return [{ event_seq: state.seq }];
    }
    if (sql.includes("FROM agent_events")) {
      return [
        {
          event_id: "evt-1",
          run_id: "run-1",
          conversation_id: "conv-1",
          sequence_id: 1,
          type: "run.started",
          agent_id: null,
          task_id: null,
          payload: JSON.stringify({ mode: "auto" }),
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ];
    }
    void params;
    return undefined;
  });
  const env = {
    DB: db,
    RUN_ROOM: {
      idFromName: (name: string) => "room:" + name,
      get: () => ({
        fetch: async (_url: string, init: { body: string }) => {
          state.published.push(JSON.parse(init.body));
          return new Response("ok");
        },
      }),
    },
  } as unknown as Env;
  return { env, calls };
}

describe("emitEvent", () => {
  it("assigns a monotonic sequence per run", async () => {
    const state = { seq: 0, published: [] as unknown[] };
    const { env } = envWith(state);
    const first = await emitEvent(env, { runId: "run-1", conversationId: "conv-1", type: "run.started" });
    const second = await emitEvent(env, { runId: "run-1", conversationId: "conv-1", type: "plan.ready" });
    expect(first.sequence_id).toBe(1);
    expect(second.sequence_id).toBe(2);
    expect(second.sequence_id).toBeGreaterThan(first.sequence_id);
  });

  it("gives every event a unique id", async () => {
    const state = { seq: 0, published: [] as unknown[] };
    const { env } = envWith(state);
    const a = await emitEvent(env, { runId: "run-1", conversationId: "conv-1", type: "run.started" });
    const b = await emitEvent(env, { runId: "run-1", conversationId: "conv-1", type: "run.started" });
    expect(a.event_id).not.toBe(b.event_id);
    expect(a.event_id.startsWith("evt")).toBe(true);
  });

  it("broadcasts the event to the conversation room", async () => {
    const state = { seq: 0, published: [] as unknown[] };
    const { env } = envWith(state);
    const event = await emitEvent(env, {
      runId: "run-1",
      conversationId: "conv-9",
      type: "task.started",
      agentId: "agent-1",
      payload: { key: "research" },
    });
    expect(state.published).toHaveLength(1);
    expect((state.published[0] as { event_id: string }).event_id).toBe(event.event_id);
  });

  it("persists the payload as JSON", async () => {
    const state = { seq: 0, published: [] as unknown[] };
    const { env, calls } = envWith(state);
    await emitEvent(env, {
      runId: "run-1",
      conversationId: "conv-1",
      type: "plan.ready",
      payload: { tasks: 3 },
    });
    const insert = calls.find((c) => c.sql.includes("INSERT INTO agent_events"));
    expect(insert).toBeTruthy();
    expect(JSON.parse(String(insert?.params[7]))).toEqual({ tasks: 3 });
  });
});

describe("listEvents", () => {
  it("maps stored rows to typed events", async () => {
    const state = { seq: 0, published: [] as unknown[] };
    const { env } = envWith(state);
    const events = await listEvents(env, "run-1", 0);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("run.started");
    expect(events[0].payload).toEqual({ mode: "auto" });
  });
});

describe("audit", () => {
  it("records an audit row", async () => {
    const state = { seq: 0, published: [] as unknown[] };
    const { env, calls } = envWith(state);
    await audit(env, "agent.updated", "owner", "agent-1", { fields: ["model_id"] });
    const insert = calls.find((c) => c.sql.includes("INSERT INTO audit_events"));
    expect(insert).toBeTruthy();
    expect(insert?.params[2]).toBe("agent.updated");
  });
});
