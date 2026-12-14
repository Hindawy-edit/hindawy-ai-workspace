// The one-line live status shown while a run works. Pure functions: the page feeds them the
// streamed events (live) or the stored run state (after a reconnect), and gets back the single
// line to render. No guessing: an unknown event type changes nothing.
import type { AgentEvent } from "../../shared/types";

export interface StageLine {
  agent: string;
  action: string;
}

export const ACTIVE_RUN_STATUSES = ["queued", "planning", "running", "reviewing", "revision"];

export function isRunActive(status: string | undefined | null): boolean {
  return !!status && ACTIVE_RUN_STATUSES.includes(status);
}

/** Plain words for the work a task is doing, from its key and title. */
export function actionForTask(key: string, title: string): string {
  const text = (key + " " + title).toLowerCase();
  if (/research|search|source/.test(text)) return "is searching the web";
  if (/analy|analys|visual|motion|frame/.test(text)) return "is analysing the material";
  if (/review|critique|audit/.test(text)) return "is reviewing the work";
  if (/answer|synthes|final|assemble/.test(text)) return "is writing the answer";
  if (/plan|decompos/.test(text)) return "is planning the work";
  return "is working";
}

interface EventPayload {
  agent_name?: unknown;
  key?: unknown;
  title?: unknown;
  task?: unknown;
  stage?: unknown;
}

/** The stage line implied by the newest relevant event, or null when the run is over. */
export function stageLineFromEvents(events: AgentEvent[], runId?: string | null): StageLine | null {
  const relevant = runId ? events.filter((e) => e.run_id === runId) : events;
  for (let i = relevant.length - 1; i >= 0; i--) {
    const event = relevant[i];
    const payload = (event.payload ?? {}) as EventPayload;
    switch (event.type) {
      case "run.completed":
      case "run.partial":
      case "run.failed":
      case "run.cancelled":
        return null;
      case "run.planning":
        return {
          agent: "Chief Planner",
          action: String(payload.stage ?? "") === "planned" ? "is assigning the work" : "is planning the work",
        };
      case "task.started":
      case "agent.started":
        return {
          agent: String(payload.agent_name ?? "An agent"),
          action: actionForTask(String(payload.key ?? ""), String(payload.title ?? payload.task ?? "")),
        };
      case "source.found":
      case "source.verified":
        return { agent: "Research", action: "is checking the sources it found" };
      case "task.completed":
      case "agent.completed":
        return { agent: String(payload.agent_name ?? "An agent"), action: "has finished its step" };
      default:
        break;
    }
  }
  return null;
}

/** Same line rebuilt from stored state, so a reload shows the true stage rather than nothing. */
export function stageLineFromRun(
  run: { status: string } | null,
  tasks: { task_key: string; title: string; status: string; agent_name?: string }[],
  agentRuns: { agent_name: string; status: string }[],
): StageLine | null {
  if (!run || !isRunActive(run.status)) return null;
  if (run.status === "queued") return { agent: "Workspace", action: "is starting the run" };
  if (run.status === "planning") return { agent: "Chief Planner", action: "is planning the work" };
  const running = tasks.find((t) => t.status === "running");
  if (running) {
    return {
      agent: running.agent_name ?? "An agent",
      action: actionForTask(running.task_key, running.title),
    };
  }
  const activeAgent = agentRuns.find((a) => a.status === "running");
  if (activeAgent) return { agent: activeAgent.agent_name, action: "is working" };
  if (run.status === "reviewing") return { agent: "Reviewer", action: "is reviewing the work" };
  if (run.status === "revision") return { agent: "Workspace", action: "is reworking the requested steps" };
  return { agent: "Workspace", action: "is working" };
}
