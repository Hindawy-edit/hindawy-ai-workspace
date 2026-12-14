/**
 * Phase 4.4: why a run changed route or stopped.
 *
 * A provider account running out of quota, a temporary rate limit, a model that no longer exists and
 * a task no free model can serve are four different events. Collapsing them into one generic failure
 * tells the user the wrong thing, so this module classifies the attempt rows into one notice with an
 * explicit reason, and decides whether a retry would be meaningful.
 *
 * Retrying is only meaningful when nothing was completed. A retry starts a new run that redoes the
 * pipeline, so offering it after partial work would duplicate the work and spend quota twice.
 */

export type UsageNoticeReason =
  | "none"
  | "provider_quota_exhausted"
  | "provider_rate_limited"
  | "model_unavailable"
  | "no_qualified_free_model"
  | "unsupported_modality"
  | "provider_error";

export interface AttemptFact {
  attempt_number: number;
  provider: string;
  model: string;
  status: string;
  error_class?: string | null;
  failover_reason?: string | null;
}

export interface UsageNotice {
  kind: "none" | "failover" | "stopped";
  reason: UsageNoticeReason;
  /** The provider account that ran out, when the reason is a provider-wide one. */
  exhausted_provider: string | null;
  /** The provider whose endpoint produced the failure, whatever the reason. */
  failed_provider: string | null;
  /** The endpoint that actually answered, when the run continued somewhere else. */
  moved_to: { provider: string; model: string } | null;
  /** The model that no longer exists, when that is the reason. */
  failed_model: string | null;
  /** Some tasks completed, so the result on screen is partial rather than empty. */
  partial: boolean;
  completed_tasks: number;
  retry_meaningful: boolean;
  retry_note: string;
}

const SUCCESS = new Set(["succeeded", "success", "ok"]);

/**
 * Classifies one failed attempt. The provider's error class wins where it is set, because it comes
 * from the status code; the free-text reason only fills in when there is no class.
 */
export function classifyAttemptFailure(attempt: AttemptFact): UsageNoticeReason {
  const cls = (attempt.error_class ?? "").toUpperCase();
  const text = `${attempt.error_class ?? ""} ${attempt.failover_reason ?? ""}`.toLowerCase();
  if (cls === "B_QUOTA") return "provider_quota_exhausted";
  if (cls === "C_RATE_LIMIT") return "provider_rate_limited";
  if (cls === "G_MODEL_UNAVAILABLE") return "model_unavailable";
  if (cls.startsWith("F_")) return "provider_error";
  if (/no_qualified_free_model|no qualified free model/.test(text)) return "no_qualified_free_model";
  if (/unsupported|modality/.test(text)) return "unsupported_modality";
  if (/quota|insufficient|credit|out of allowance/.test(text)) return "provider_quota_exhausted";
  if (/rate.?limit|too many requests/.test(text)) return "provider_rate_limited";
  if (/model_unavailable|no such model|not a valid model|decommission|retired/.test(text)) return "model_unavailable";
  return "none";
}

function base(completed: number): UsageNotice {
  return {
    kind: "none",
    reason: "none",
    exhausted_provider: null,
    failed_provider: null,
    moved_to: null,
    failed_model: null,
    partial: completed > 0,
    completed_tasks: completed,
    retry_meaningful: false,
    retry_note: "nothing failed",
  };
}

/**
 * Builds the notice for one run. The run's ending decides the kind: if its last attempt failed, that
 * failure is why the run stopped, even when earlier attempts succeeded. If the last attempt succeeded,
 * any failure before it was a route change.
 */
export function buildUsageNotice(attempts: AttemptFact[], options: { completedTasks?: number } = {}): UsageNotice {
  const completed = Math.max(0, Number(options.completedTasks ?? 0));
  const ordered = [...attempts].sort((a, b) => a.attempt_number - b.attempt_number);
  if (!ordered.length) return base(completed);

  const isSuccess = (a: AttemptFact) => SUCCESS.has(a.status.toLowerCase());
  const lastSuccessIndex = ordered.reduce((acc, a, i) => (isSuccess(a) ? i : acc), -1);

  const failuresAfterLastSuccess = ordered.slice(lastSuccessIndex + 1).filter((a) => !isSuccess(a));
  const failuresBefore = ordered.slice(0, Math.max(lastSuccessIndex, 0)).filter((a) => !isSuccess(a));
  const pool = failuresAfterLastSuccess.length ? failuresAfterLastSuccess : failuresBefore;

  const ranked = pool.map((attempt) => ({ attempt, reason: classifyAttemptFailure(attempt) }));
  const chosen =
    ranked.find((r) => r.reason === "provider_quota_exhausted") ??
    ranked.find((r) => r.reason === "provider_rate_limited") ??
    ranked.find((r) => r.reason === "model_unavailable") ??
    ranked.find((r) => r.reason === "no_qualified_free_model") ??
    ranked.find((r) => r.reason === "unsupported_modality") ??
    ranked[ranked.length - 1] ??
    null;

  if (!chosen) return base(completed);

  const reason = chosen.reason;
  const providerWide = reason === "provider_quota_exhausted" || reason === "provider_rate_limited";
  const notice: UsageNotice = {
    ...base(completed),
    reason,
    exhausted_provider: providerWide ? chosen.attempt.provider : null,
    failed_provider: chosen.attempt.provider,
    failed_model: reason === "model_unavailable" ? chosen.attempt.model : null,
  };

  // The run ended on a failure: work stopped, whatever ran before it.
  if (failuresAfterLastSuccess.length) {
    const retryable =
      reason === "provider_rate_limited" || reason === "provider_quota_exhausted" || reason === "provider_error" || reason === "none";
    let retry_note: string;
    if (completed > 0) {
      retry_note = `this run already completed ${completed} task${completed === 1 ? "" : "s"}, and a retry starts a new run that would redo them`;
    } else if (reason === "model_unavailable") {
      retry_note = "this model is no longer available, so a retry would fail the same way";
    } else if (reason === "no_qualified_free_model") {
      retry_note = "no free model qualifies for this task";
    } else if (reason === "unsupported_modality") {
      retry_note = "no free model accepts this kind of input";
    } else if (reason === "provider_quota_exhausted") {
      retry_note = "retrying can work once the provider's quota window resets";
    } else if (reason === "provider_rate_limited") {
      retry_note = "retrying can work once the rate limit cooldown ends";
    } else if (reason === "provider_error") {
      retry_note = "the provider returned a server error, which is usually temporary";
    } else {
      retry_note = "retrying may work; nothing has been completed yet";
    }
    return {
      ...notice,
      kind: "stopped",
      retry_meaningful: completed === 0 && retryable,
      retry_note,
    };
  }

  const success = lastSuccessIndex >= 0 ? ordered[lastSuccessIndex] : null;
  if (success) {
    // Something answered after the failure, so this is a route change rather than a stop.
    return {
      ...notice,
      kind: "failover",
      moved_to: { provider: success.provider, model: success.model },
      retry_meaningful: false,
      retry_note: "the run continued on another endpoint, so there is nothing to retry",
    };
  }

  return { ...notice, kind: "stopped", retry_meaningful: false, retry_note: "nothing answered this run" };
}
