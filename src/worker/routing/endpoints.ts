// Endpoint-level routing: canonical model identity is separate from the provider that serves it.
// Pure selection logic only, so every rule here is unit-testable without a database or network.

export type BillingStatus =
  | "free_active"
  | "free_shared_quota"
  | "free_trial"
  | "free_credit_only"
  | "free_quota_low"
  | "free_quota_exhausted"
  | "paid_locked"
  | "unverified"
  | "unavailable"
  | "deprecated"
  | "inactive_user_replaced";

export const CHAT_PROTOCOLS = ["openai-compatible", "google-generate-content"] as const;

export interface EndpointCandidate {
  endpoint_id: string;
  canonical_model_id: string;
  provider_id: string;
  provider_model_id: string;
  protocol: string;
  billing_status: BillingStatus | string;
  status: string;
  enabled: number;
  priority: number;
  input_modalities: string[];
  output_modalities: string[];
  supports_images?: number;
  supports_video?: number;
  supports_audio?: number;
  supports_tools?: number;
  supports_json_mode?: number;
  data_use_policy?: string;
}

export interface EndpointSelectOptions {
  production: boolean;
  required: string[];
  /** Provider accounts whose shared quota is spent. A shared bucket blocks every endpoint on it. */
  exhausted?: string[];
}

export interface EndpointRejection {
  endpoint: string;
  reason: string;
}

export interface EndpointSelection {
  chosen: EndpointCandidate | null;
  rejected: EndpointRejection[];
  status: "selected" | "quota_exhausted" | "no_capable_endpoint";
}

/** Why this endpoint may not serve a request, or null when it may. */
export function endpointRejection(ep: EndpointCandidate, opts: EndpointSelectOptions): string | null {
  if (ep.enabled !== 1) return "disabled";
  if (ep.status === "deprecated" || ep.billing_status === "deprecated") return "deprecated by the provider";
  if (ep.status === "inactive_user_replaced" || ep.billing_status === "inactive_user_replaced") return "replaced and inactive";
  if (ep.billing_status === "paid_locked") return "paid endpoint locked by the zero-spend policy";
  if (ep.billing_status === "free_credit_only") return "free credit only: credits are not spendable under the zero-spend policy";
  if (ep.billing_status === "free_quota_low") return "free quota low: safety reserve reached";
  if (ep.billing_status === "unverified" || ep.status === "unverified") return "free entitlement not verified";
  if (ep.billing_status === "free_quota_exhausted") return "free quota exhausted";
  if (ep.billing_status === "unavailable" || ep.status === "unavailable") return "provider currently cannot serve this endpoint";
  if (ep.billing_status === "free_trial" && opts.production) return "trial endpoint blocked in production";
  if (!(CHAT_PROTOCOLS as readonly string[]).includes(ep.protocol)) return "protocol " + ep.protocol + " is not a chat contract";
  const missing = opts.required.filter((m) => !ep.input_modalities.includes(m));
  if (missing.length) return "missing modality " + missing.join(",");
  if ((opts.exhausted ?? []).includes(ep.provider_id)) return "account quota exhausted";
  return null;
}

/**
 * Chooses the first eligible endpoint in the given order. Preference order is the caller's:
 * the agent's canonical model first, then the remaining team. An exhausted account returns
 * quota_exhausted rather than a paid endpoint, and a paid endpoint is never a fallback.
 */
export function selectEndpoint(candidates: EndpointCandidate[], opts: EndpointSelectOptions): EndpointSelection {
  const rejected: EndpointRejection[] = [];
  let sawQuota = false;
  const ordered = [...candidates].sort((a, b) => a.priority - b.priority);
  for (const ep of ordered) {
    const reason = endpointRejection(ep, opts);
    if (reason) {
      if (reason === "account quota exhausted") sawQuota = true;
      rejected.push({ endpoint: ep.provider_id + "/" + ep.provider_model_id, reason });
      continue;
    }
    return { chosen: ep, rejected, status: "selected" };
  }
  return { chosen: null, rejected, status: sawQuota ? "quota_exhausted" : "no_capable_endpoint" };
}

/** The modalities a request needs, derived from an agent's declared input modalities. */
export function requiredModalitiesFor(inputModalities: string[]): string[] {
  const media = inputModalities.filter((m) => m === "image" || m === "video" || m === "audio" || m === "pdf");
  return media.length ? media : ["text"];
}

/** Which providers share one account-level quota bucket. */
export const SHARED_ACCOUNT_QUOTA: Record<string, string> = {
  openrouter: "openrouter",
  gemini: "gemini",
  groq: "groq",
  cloudflare: "cloudflare",
  nvidia_nim_trial: "nvidia_nim_trial",
};

export function quotaBucket(providerId: string): string {
  return SHARED_ACCOUNT_QUOTA[providerId] ?? providerId;
}
