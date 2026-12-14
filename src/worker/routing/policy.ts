// Quota-aware routing policy. Pure functions: deterministic, no network, no I/O.

export const FREE_ONLY_POLICY = {
  allowPaidModels: false,
  paidFallback: false,
  maxSpendUsd: 0,
  requireVerifiedZeroPrice: true,
  rejectUnknownPricing: true,
  rejectTrialOnlyInProduction: true,
  allowProviderAutoUpgrade: false,
  allowCreditPurchase: false,
} as const;

export type Complexity = "TRIVIAL" | "STANDARD" | "COMPLEX" | "CRITICAL";
export type RouteMode = "auto" | "full" | "single" | "research" | "creative" | "motion" | "review" | "custom";
export type AccessClass = "free_tier" | "free_variant" | "trial_only" | "paid" | "unknown";
export type Modality = "text" | "image" | "video" | "audio" | "pdf";

export const HYDROGEN_MODEL_ID = "gemini-4-hydrogen";
export const HYDROGEN_HARD_MAX = 2;

export interface HydrogenSettings {
  enabled: boolean;
  maxCallsPerRun: number;
}

/** Deterministic complexity estimate. Never calls a model. */
export function estimateComplexity(brief: string, opts: { attachments?: number; mode?: RouteMode; explicitSupervision?: boolean } = {}): Complexity {
  const text = brief.trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  const disciplines = ["research", "design", "motion", "video", "code", "document", "brand", "strategy", "compare", "benchmark"].filter((d) =>
    text.toLowerCase().includes(d),
  ).length;
  if (opts.explicitSupervision && disciplines >= 3 && words > 120) return "CRITICAL";
  if (words <= 20 && !opts.attachments && disciplines <= 1) return "TRIVIAL";
  if (disciplines >= 3 || words > 200 || (opts.attachments ?? 0) > 3 || opts.mode === "full") return "COMPLEX";
  return "STANDARD";
}

/** Per-run Hydrogen call budget. Hard maximum is 2; trivial work gets 0. */
export function hydrogenBudget(complexity: Complexity, mode: RouteMode, settings: HydrogenSettings, explicitSupervision = false): number {
  if (!settings.enabled) return 0;
  const cap = Math.max(0, Math.min(HYDROGEN_HARD_MAX, Math.floor(settings.maxCallsPerRun)));
  if (complexity === "TRIVIAL") return 0;
  if (complexity === "STANDARD") return explicitSupervision ? Math.min(1, cap) : 0;
  if (mode === "full") return complexity === "CRITICAL" || complexity === "COMPLEX" ? Math.min(2, cap) : Math.min(1, cap);
  return Math.min(1, cap);
}

export interface RoutableModel {
  provider: string;
  model_id: string;
  is_free: number;
  prompt_price: number;
  completion_price: number;
  access_class?: AccessClass;
  input_modalities: string[];
  output_modalities?: string[];
  status: string;
  enabled?: number;
  roles?: string[];
}

export interface RejectReason {
  model: string;
  reason: string;
}

/** Free-only + environment eligibility. Unknown or paid pricing is never routable. */
export function eligibility(m: RoutableModel, env: { production: boolean }): string | null {
  if (m.enabled === 0) return "disabled";
  if (m.status === "deprecated") return "deprecated";
  if (m.status === "inactive_user_replaced") return "replaced and inactive";
  if (!m.is_free || m.prompt_price !== 0 || m.completion_price !== 0) return "not verified zero price";
  if (m.access_class === "paid" || m.access_class === "unknown") return "access class " + m.access_class;
  if (m.access_class === "trial_only" && env.production) return "trial-only provider blocked in production";
  if (m.provider === "nvidia_nim_trial" && env.production) return "trial-only provider blocked in production";
  return null;
}

export interface SelectInput {
  candidates: RoutableModel[];
  required: Modality[];
  production: boolean;
  /** Provider ids whose quota is exhausted; skipped, never replaced by a paid route. */
  exhausted?: string[];
  /** Candidate order is preference order. */
  forbidEmbeddingOnlyChat?: boolean;
}

export interface Selection {
  chosen: RoutableModel | null;
  rejected: RejectReason[];
  status: "selected" | "quota_exhausted" | "no_capable_model";
}

const NON_CHAT = /embed|rerank|parse/i;

export function selectModel(input: SelectInput): Selection {
  const rejected: RejectReason[] = [];
  const exhausted = new Set(input.exhausted ?? []);
  let sawQuota = false;
  for (const m of input.candidates) {
    const name = m.provider + "/" + m.model_id;
    const e = eligibility(m, { production: input.production });
    if (e) {
      rejected.push({ model: name, reason: e });
      continue;
    }
    if (NON_CHAT.test(m.model_id)) {
      rejected.push({ model: name, reason: "not a chat generator (embedding, rerank or parse model)" });
      continue;
    }
    const missing = input.required.filter((r) => !m.input_modalities.includes(r));
    if (missing.length) {
      rejected.push({ model: name, reason: "missing modality " + missing.join(",") });
      continue;
    }
    if (exhausted.has(m.provider)) {
      sawQuota = true;
      rejected.push({ model: name, reason: "provider quota exhausted" });
      continue;
    }
    return { chosen: m, rejected, status: "selected" };
  }
  return { chosen: null, rejected, status: sawQuota ? "quota_exhausted" : "no_capable_model" };
}
