import type { Env } from "../env";
import { all, first } from "../db";
import { ApiError } from "../lib/errors";
import { HYDROGEN_MODEL_ID, HYDROGEN_HARD_MAX, hydrogenBudget, type Complexity, type RouteMode, type HydrogenSettings } from "./policy";

/**
 * Gemini Hydrogen is the strategic supervisor, not the workforce. This module enforces the
 * per-run call budget so no code path can spend Hydrogen on every subtask. The settings are
 * environment driven, persisted values are read from the DB where present, and the hard
 * maximum of two calls per run cannot be raised from configuration.
 */
export function hydrogenSettings(env: Env): HydrogenSettings {
  // Hydrogen was replaced by the three-agent Video & Visual group on 2026-12-06. It stays
  // disabled unless the owner explicitly turns it back on with HYDROGEN_ENABLED=true, and its
  // records, endpoints and history are preserved. Disabled means a budget of zero calls.
  const enabled = (env.HYDROGEN_ENABLED ?? "false") === "true";
  const raw = Number(env.MAX_HYDROGEN_CALLS_PER_RUN ?? "1");
  const maxCallsPerRun = Number.isFinite(raw) ? Math.max(0, Math.min(HYDROGEN_HARD_MAX, Math.floor(raw))) : 1;
  return { enabled, maxCallsPerRun };
}

/** Complexity of a planned run, derived from the plan itself. Deterministic, no model call. */
export function complexityFromPlan(taskCount: number, mode: RouteMode): Complexity {
  if (taskCount <= 1 && mode !== "full") return "STANDARD";
  if (taskCount >= 4 || mode === "full") return "COMPLEX";
  return "STANDARD";
}

export interface HydrogenState {
  used: number;
  budget: number;
  allowed: boolean;
  reason: string;
}

export async function hydrogenState(env: Env, runId: string, complexity: Complexity, mode: RouteMode, explicitSupervision = false): Promise<HydrogenState> {
  const settings = hydrogenSettings(env);
  const budget = hydrogenBudget(complexity, mode, settings, explicitSupervision);
  const row = await first<{ c: number }>(
    env.DB,
    "SELECT COUNT(*) AS c FROM agent_runs WHERE run_id = ? AND model_id = ?",
    runId,
    HYDROGEN_MODEL_ID,
  );
  const used = Number(row?.c ?? 0);
  const allowed = used < budget;
  return {
    used,
    budget,
    allowed,
    reason: !settings.enabled
      ? "Hydrogen is disabled in settings"
      : budget === 0
        ? "complexity " + complexity + " in mode " + mode + " does not justify a Hydrogen call"
        : allowed
          ? "Hydrogen call " + (used + 1) + " of " + budget + " for this run"
          : "Hydrogen budget exhausted (" + used + "/" + budget + ")",
  };
}

/** Called immediately before any Hydrogen call. Refuses rather than silently overspending. */
export async function assertHydrogenBudget(env: Env, runId: string, complexity: Complexity, mode: RouteMode, explicitSupervision = false): Promise<HydrogenState> {
  const state = await hydrogenState(env, runId, complexity, mode, explicitSupervision);
  if (!state.allowed) {
    throw new ApiError("hydrogen_budget_exceeded", state.reason, 409);
  }
  return state;
}

export async function hydrogenUsageToday(env: Env): Promise<number> {
  const rows = await all<{ c: number }>(
    env.DB,
    "SELECT COUNT(*) AS c FROM agent_runs WHERE model_id = ? AND started_at >= ?",
    HYDROGEN_MODEL_ID,
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
  );
  return Number(rows[0]?.c ?? 0);
}
