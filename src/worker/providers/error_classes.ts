/**
 * Provider failures fall into a small number of classes. The class, not the message text, decides
 * whether the call is retried on the same endpoint, moved to another provider, or stopped.
 */
export type ProviderErrorClass =
  | "A_auth"
  | "B_quota"
  | "C_rate_limit"
  | "D_timeout"
  | "E_bad_request"
  | "F_provider_5xx"
  | "G_model_unavailable"
  | "H_unknown";

export interface ErrorClassVerdict {
  errorClass: ProviderErrorClass;
  /** Worth trying the same endpoint again. */
  retriable: boolean;
  /** This provider cannot serve the call now; move to another provider. */
  switchProvider: boolean;
  /** Counts toward the endpoint circuit breaker. A quota answer does not: the endpoint is healthy. */
  countsTowardCircuit: boolean;
  /** The endpoint must leave routing: the model no longer exists or is not available for free. */
  markUnavailable: boolean;
  /** One line for the attempt row and the activity log. */
  note: string;
}

const AUTH = /(^|\b)(401|403)\b|invalid api key|unauthori[sz]ed|forbidden|authentication/i;
const QUOTA = /quota|daily free limit|insufficient|402|credit|exhausted|out of allowance/i;
const RATE = /rate.?limit|429|too many requests|per-minute/i;
const TIMEOUT = /timeout|timed out|408|504|aborted/i;
const BAD_REQUEST = /(^|\b)(400|422)\b|invalid request|schema|validation|context length|max_tokens/i;
const SERVER = /(^|\b)(500|502|503|529)\b|internal server error|bad gateway|service unavailable|overloaded/i;
const GONE = /unavailable for free|use this slug instead|not a valid model|no such model|model_not_found|decommission|retired|404/i;

export function classifyProviderError(status: number | undefined, message: string): ErrorClassVerdict {
  const text = message ?? "";
  const code = typeof status === "number" ? status : undefined;

  if (code === 401 || code === 403 || AUTH.test(text)) {
    return {
      errorClass: "A_auth",
      retriable: false,
      switchProvider: true,
      countsTowardCircuit: false,
      markUnavailable: false,
      note: "credential rejected by the provider",
    };
  }
  if (code === 402 || QUOTA.test(text)) {
    return {
      errorClass: "B_quota",
      retriable: false,
      switchProvider: true,
      countsTowardCircuit: false,
      markUnavailable: false,
      note: "provider quota spent",
    };
  }
  if (code === 429 || RATE.test(text)) {
    return {
      errorClass: "C_rate_limit",
      retriable: true,
      switchProvider: true,
      countsTowardCircuit: false,
      markUnavailable: false,
      note: "provider rate limit",
    };
  }
  if (code === 408 || code === 504 || TIMEOUT.test(text)) {
    return {
      errorClass: "D_timeout",
      retriable: true,
      switchProvider: true,
      countsTowardCircuit: true,
      markUnavailable: false,
      note: "timeout",
    };
  }
  if (GONE.test(text) || code === 404) {
    return {
      errorClass: "G_model_unavailable",
      retriable: false,
      switchProvider: true,
      countsTowardCircuit: false,
      markUnavailable: true,
      note: "model unavailable",
    };
  }
  if (code === 400 || code === 422 || BAD_REQUEST.test(text)) {
    return {
      errorClass: "E_bad_request",
      retriable: false,
      switchProvider: false,
      countsTowardCircuit: false,
      markUnavailable: false,
      note: "request rejected as invalid",
    };
  }
  if (code === 500 || code === 502 || code === 503 || SERVER.test(text)) {
    return {
      errorClass: "F_provider_5xx",
      retriable: true,
      switchProvider: true,
      countsTowardCircuit: true,
      markUnavailable: false,
      note: "provider server error",
    };
  }
  return {
    errorClass: "H_unknown",
    retriable: true,
    switchProvider: false,
    countsTowardCircuit: true,
    markUnavailable: false,
    note: "unclassified provider error",
  };
}

/** Reasoning models can spend a small budget on reasoning and answer nothing; that is not a failure class. */
export function isReasoningWithoutContent(message: string): boolean {
  return /reasoning but no content/i.test(message);
}
