import { describe, expect, it } from "vitest";
import { actionForTask, isRunActive, stageLineFromEvents, stageLineFromRun } from "../../src/web/lib/stage";
import type { AgentEvent } from "../../src/shared/types";

const ev = (type: string, payload: Record<string, unknown> = {}, runId = "run1"): AgentEvent =>
  ({ id: "e" + Math.random(), run_id: runId, type, payload, created_at: "2026-12-06T21:00:00.000Z" }) as unknown as AgentEvent;

describe("stage line", () => {
  it("knows which run statuses are live", () => {
    expect(isRunActive("planning")).toBe(true);
    expect(isRunActive("running")).toBe(true);
    expect(isRunActive("completed")).toBe(false);
    expect(isRunActive("partial")).toBe(false);
    expect(isRunActive(null)).toBe(false);
  });

  it("maps a task to plain words", () => {
    expect(actionForTask("research", "Reference research")).toBe("is searching the web");
    expect(actionForTask("analysis", "Visual analysis")).toBe("is analysing the material");
    expect(actionForTask("review", "Independent review")).toBe("is reviewing the work");
    expect(actionForTask("answer", "Final answer")).toBe("is writing the answer");
    expect(actionForTask("plan", "Plan the work")).toBe("is planning the work");
  });

  it("names the agent and stage from the newest event", () => {
    const line = stageLineFromEvents([
      ev("run.planning", { stage: "planning" }),
      ev("task.started", { agent_name: "Creative Researcher", key: "research", title: "Reference research" }),
    ]);
    expect(line).toEqual({ agent: "Creative Researcher", action: "is searching the web" });
  });

  it("ignores events from another run", () => {
    const line = stageLineFromEvents(
      [ev("task.started", { agent_name: "Other", key: "research" }, "run2"), ev("run.planning", { stage: "planned" })],
      "run1",
    );
    expect(line).toEqual({ agent: "Chief Planner", action: "is assigning the work" });
  });

  it("disappears when the run ends", () => {
    const line = stageLineFromEvents([
      ev("task.started", { agent_name: "Creative Researcher", key: "research" }),
      ev("run.completed", {}),
    ]);
    expect(line).toBeNull();
  });

  it("rebuilds the true stage from stored state after a reconnect", () => {
    expect(stageLineFromRun({ status: "planning" }, [], [])).toEqual({ agent: "Chief Planner", action: "is planning the work" });
    expect(
      stageLineFromRun(
        { status: "running" },
        [{ task_key: "research", title: "Reference research", status: "running", agent_name: "Creative Researcher" }],
        [],
      ),
    ).toEqual({ agent: "Creative Researcher", action: "is searching the web" });
    expect(stageLineFromRun({ status: "completed" }, [], [])).toBeNull();
  });
});
