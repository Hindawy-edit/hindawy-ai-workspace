import type { Env } from "../env";
import type { AgentRecord } from "../../shared/types";
import { all } from "../db";
import { selectModel, eligibility, type Modality, type RoutableModel, type Selection } from "./policy";

/** Candidate order is preference order: the agent's own fallback chain first, then registry order. */
export function productionMode(env: Env): boolean {
  return (env.ENVIRONMENT ?? "development") === "production";
}

export async function registryCandidates(env: Env): Promise<RoutableModel[]> {
  const rows = await all<Record<string, unknown>>(
    env.DB,
    "SELECT provider, model_id, is_free, prompt_price, completion_price, access_class, input_modalities, status, enabled FROM model_profiles WHERE provider <> 'mock' ORDER BY is_free DESC, provider ASC, model_id ASC LIMIT 400",
  );
  return rows.map((r) => ({
    provider: String(r.provider),
    model_id: String(r.model_id),
    is_free: Number(r.is_free ?? 0),
    prompt_price: Number(r.prompt_price ?? 0),
    completion_price: Number(r.completion_price ?? 0),
    access_class: (r.access_class as RoutableModel["access_class"]) ?? "unknown",
    input_modalities: parseArray(r.input_modalities),
    status: String(r.status ?? "unverified"),
    enabled: Number(r.enabled ?? 1),
  }));
}

function parseArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v !== "string" || !v) return [];
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function requiredModalities(agent: AgentRecord): Modality[] {
  const out = agent.input_modalities.filter((m): m is Modality => m === "image" || m === "video" || m === "audio" || m === "pdf");
  return out.length ? out : ["text"];
}

export interface RouteChoice {
  provider: string;
  model: string;
  note: string;
}

/**
 * Chooses the route for one agent call. The agent's configured model is used when it is
 * eligible; otherwise the first eligible free model that has the required modalities is
 * chosen. Paid, unknown-priced and trial-only-in-production rows are never chosen, and an
 * exhausted free pool returns a quota status instead of a paid fallback.
 */
export async function chooseRoute(env: Env, agent: AgentRecord, exhausted: string[] = []): Promise<{ choice: RouteChoice | null; selection: Selection }> {
  const required = requiredModalities(agent);
  const candidates = await registryCandidates(env);
  const ordered = sortByPreference(candidates, agent);
  const selection = selectModel({ candidates: ordered, required, production: productionMode(env), exhausted });
  if (!selection.chosen) return { choice: null, selection };
  const chosen = selection.chosen;
  return {
    choice: {
      provider: chosen.provider,
      model: chosen.model_id,
      note: chosen.provider === agent.provider && chosen.model_id === agent.model_id ? "configured route" : "fallback route (configured model not eligible)",
    },
    selection,
  };
}

function sortByPreference(candidates: RoutableModel[], agent: AgentRecord): RoutableModel[] {
  const key = (m: RoutableModel) => m.provider + "/" + m.model_id;
  const preferred = new Map<string, number>();
  preferred.set(agent.provider + "/" + agent.model_id, 0);
  agent.fallback_models.forEach((m, i) => {
    const withProvider = m.includes("/") ? m : agent.provider + "/" + m;
    if (!preferred.has(withProvider)) preferred.set(withProvider, i + 1);
  });
  return [...candidates].sort((a, b) => {
    const pa = preferred.get(key(a)) ?? Number.MAX_SAFE_INTEGER;
    const pb = preferred.get(key(b)) ?? Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return 0;
  });
}

export function isEligible(m: RoutableModel, production: boolean): boolean {
  return eligibility(m, { production }) === null;
}
