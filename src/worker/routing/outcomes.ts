/**
 * Routing outcomes.
 *
 * A model failing and a provider's account running out of quota are different events with different
 * consequences: a failed model may be replaced by another model on the same provider, while an
 * exhausted provider account must be left entirely, because every model on it draws from the same
 * allowance. `providerWide` is that distinction, and the call loop uses it to exclude the whole
 * provider instead of walking its other models.
 */
export type RoutingOutcome =
  | "model_unavailable"
  | "model_endpoint_failed"
  | "provider_rate_limited"
  | "provider_quota_exhausted"
  | "provider_temporarily_unavailable"
  | "no_qualified_free_model"
  | "paid_route_blocked";

export interface RouteFailureVerdict {
  outcome: RoutingOutcome;
  /** The whole provider account must be skipped for the rest of this call. */
  providerWide: boolean;
  /** The model itself is gone and must leave routing. */
  modelGone: boolean;
  /** Worth trying again, on this endpoint or another one. */
  retriable: boolean;
  note: string;
}

export interface RouteFailureInput {
  status?: number | null;
  message: string;
  /** The class already produced by classifyProviderError, when the caller has one. */
  errorClass?: string | null;
}

/**
 * Maps one provider failure onto a routing outcome. The provider's own status code wins where it is
 * unambiguous; the existing error class fills in the rest, so the two cannot drift apart.
 */
export function classifyRouteFailure(input: RouteFailureInput): RouteFailureVerdict {
  const status = typeof input.status === "number" ? input.status : undefined;
  const errorClass = input.errorClass ?? null;
  const text = input.message ?? "";

  const isGone =
    errorClass === "G_model_unavailable" ||
    status === 404 ||
    /model_not_found|no such model|not a valid model|use this slug instead|decommission|retired/i.test(text);
  if (isGone) {
    return {
      outcome: "model_unavailable",
      providerWide: false,
      modelGone: true,
      retriable: false,
      note: "this model is not available; the provider may still serve another model",
    };
  }

  const isQuota =
    errorClass === "B_quota" ||
    status === 402 ||
    /quota|insufficient|exceeded your current quota|out of allowance|credit/i.test(text);
  if (isQuota) {
    return {
      outcome: "provider_quota_exhausted",
      providerWide: true,
      modelGone: false,
      retriable: false,
      note: "the provider account has no free allowance left; every model on it shares that allowance",
    };
  }

  const isRate = errorClass === "C_rate_limit" || status === 429 || /rate.?limit|too many requests/i.test(text);
  if (isRate) {
    return {
      outcome: "provider_rate_limited",
      providerWide: true,
      modelGone: false,
      retriable: true,
      note: "the provider is rate limiting this account; another model on it would be limited too",
    };
  }

  const isAuth = errorClass === "A_auth" || status === 401 || status === 403 || /invalid api key|unauthori[sz]ed|forbidden/i.test(text);
  if (isAuth) {
    return {
      outcome: "provider_temporarily_unavailable",
      providerWide: true,
      modelGone: false,
      retriable: false,
      note: "the provider rejected this account's credential; no model on it can be called",
    };
  }

  if (errorClass === "E_bad_request" || status === 400 || status === 422) {
    return {
      outcome: "model_endpoint_failed",
      providerWide: false,
      modelGone: false,
      retriable: false,
      note: "the provider rejected the request itself",
    };
  }

  // 5xx, timeouts and anything unclassified are endpoint-level: retry or fail over to another model.
  return {
    outcome: "model_endpoint_failed",
    providerWide: false,
    modelGone: false,
    retriable: true,
    note: "this endpoint failed; another model or endpoint may still serve the call",
  };
}

/**
 * The outcome when no endpoint was chosen at all. A rejected paid or trial route is reported as such
 * rather than as "no free model exists", because the two mean different things to the operator.
 */
export function selectionOutcome(rejections: { reason: string }[]): RoutingOutcome {
  const paid = rejections.some((r) => /paid|trial|credit|locked/i.test(r.reason));
  return paid ? "paid_route_blocked" : "no_qualified_free_model";
}

/** One line for the attempt row and the activity log. */
export function describeOutcome(outcome: RoutingOutcome): string {
  switch (outcome) {
    case "model_unavailable":
      return "model unavailable";
    case "model_endpoint_failed":
      return "endpoint failed";
    case "provider_rate_limited":
      return "provider rate limited";
    case "provider_quota_exhausted":
      return "provider quota exhausted";
    case "provider_temporarily_unavailable":
      return "provider temporarily unavailable";
    case "no_qualified_free_model":
      return "no qualified free model";
    case "paid_route_blocked":
      return "paid route blocked";
  }
}
