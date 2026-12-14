import { describe, expect, it } from "vitest";
import { buildUsageNotice, classifyAttemptFailure, type AttemptFact } from "../../src/worker/usage_notice";

function attempt(over: Partial<AttemptFact> = {}): AttemptFact {
  return {
    attempt_number: 1,
    provider: "freemodel",
    model: "deepseek-v3",
    status: "failed",
    error_class: "",
    failover_reason: "",
    ...over,
  };
}

describe("usage notice", () => {
  it("names the provider that ran out and the endpoint that answered", () => {
    const notice = buildUsageNotice([
      attempt({ attempt_number: 1, status: "failed", error_class: "B_quota", failover_reason: "provider quota exhausted" }),
      attempt({ attempt_number: 2, provider: "gemini", model: "gemini-3.5-flash-lite", status: "succeeded" }),
    ]);
    expect(notice.kind).toBe("failover");
    expect(notice.reason).toBe("provider_quota_exhausted");
    expect(notice.exhausted_provider).toBe("freemodel");
    expect(notice.moved_to).toEqual({ provider: "gemini", model: "gemini-3.5-flash-lite" });
    expect(notice.retry_meaningful).toBe(false);
  });

  it("does not label a missing model as provider exhaustion", () => {
    const notice = buildUsageNotice([
      attempt({ attempt_number: 1, error_class: "G_model_unavailable", failover_reason: "this model is not available" }),
    ]);
    expect(notice.reason).toBe("model_unavailable");
    expect(notice.exhausted_provider).toBeNull();
    expect(notice.failed_model).toBe("deepseek-v3");
    expect(notice.kind).toBe("stopped");
    expect(notice.retry_meaningful).toBe(false);
  });

  it("reports a rate limit separately from quota exhaustion", () => {
    const notice = buildUsageNotice([attempt({ status: "failed", error_class: "C_rate_limit" })]);
    expect(notice.reason).toBe("provider_rate_limited");
    expect(notice.exhausted_provider).toBe("freemodel");
    expect(notice.retry_meaningful).toBe(true);
  });

  it("marks a partial result and refuses a retry that would redo completed work", () => {
    const notice = buildUsageNotice(
      [
        attempt({ attempt_number: 1, status: "succeeded", provider: "gemini", model: "gemini-3.5-flash-lite" }),
        attempt({ attempt_number: 2, status: "failed", error_class: "B_quota" }),
      ],
      { completedTasks: 3 },
    );
    expect(notice.partial).toBe(true);
    expect(notice.completed_tasks).toBe(3);
    expect(notice.retry_meaningful).toBe(false);
    expect(notice.retry_note).toContain("3 tasks");
  });

  it("stops with a retry offer when nothing ran at all", () => {
    const notice = buildUsageNotice([attempt({ status: "quota_error", error_class: "B_quota" })], { completedTasks: 0 });
    expect(notice.kind).toBe("stopped");
    expect(notice.partial).toBe(false);
    expect(notice.retry_meaningful).toBe(true);
  });

  it("says nothing when every attempt succeeded", () => {
    const notice = buildUsageNotice([attempt({ status: "succeeded" })]);
    expect(notice.kind).toBe("none");
    expect(notice.reason).toBe("none");
  });

  it("treats a failure after the last success as the reason the run stopped", () => {
    const notice = buildUsageNotice([
      attempt({ attempt_number: 1, status: "succeeded", provider: "gemini", model: "gemini-3.5-flash-lite" }),
      attempt({ attempt_number: 2, status: "failed", error_class: "B_quota" }),
    ]);
    expect(notice.kind).toBe("stopped");
    expect(notice.reason).toBe("provider_quota_exhausted");
    expect(notice.exhausted_provider).toBe("freemodel");
    expect(notice.retry_meaningful).toBe(true);
  });

  it("treats a provider server error as temporary rather than as exhaustion", () => {
    const notice = buildUsageNotice([attempt({ status: "failed", error_class: "F_provider_5xx" })]);
    expect(notice.reason).toBe("provider_error");
    expect(notice.exhausted_provider).toBeNull();
    expect(notice.failed_provider).toBe("freemodel");
    expect(notice.retry_meaningful).toBe(true);
  });

  it("classifies from the message when the provider sent no class", () => {
    expect(classifyAttemptFailure(attempt({ failover_reason: "no qualified free model for this task" }))).toBe(
      "no_qualified_free_model",
    );
    expect(classifyAttemptFailure(attempt({ failover_reason: "unsupported modality: image" }))).toBe("unsupported_modality");
  });
});
