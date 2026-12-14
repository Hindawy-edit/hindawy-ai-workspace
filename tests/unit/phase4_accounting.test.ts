import { describe, expect, it } from "vitest";
import { ACCOUNTING_NOTE, summarizeAttempts } from "../../src/worker/accounting";

describe("attempt accounting (4.2)", () => {
  const rows = [
    { status: "success", usage_source: "provider", n: 3, prompt: 100, completion: 50 },
    { status: "failed", usage_source: "provider", n: 2, prompt: 20, completion: 0 },
    { status: "success", usage_source: "estimated", n: 1, prompt: 7, completion: 3 },
    { status: "failed", usage_source: "", n: 2, prompt: 0, completion: 0 },
  ];

  it("counts every attempt, including the failed ones", () => {
    const totals = summarizeAttempts(rows);
    expect(totals.attempts).toBe(8);
    expect(totals.succeeded).toBe(4);
    expect(totals.failed).toBe(4);
  });

  it("sums prompt and completion tokens from provider_attempts only", () => {
    const totals = summarizeAttempts(rows);
    expect(totals.promptTokens).toBe(127);
    expect(totals.completionTokens).toBe(53);
    expect(totals.totalTokens).toBe(180);
  });

  it("keeps provider-reported and estimated usage distinguishable", () => {
    const totals = summarizeAttempts(rows);
    expect(totals.providerReportedAttempts).toBe(5);
    expect(totals.estimatedAttempts).toBe(1);
  });

  it("counts a row with no usage as unknown, never as a measured zero", () => {
    const totals = summarizeAttempts(rows);
    expect(totals.unknownUsageAttempts).toBe(2);
    expect(totals.usageCountedWithoutSourceAttempts).toBe(0);
  });

  // Rows written before usage_source existed carry real token counts with no source. They belong in the
  // token totals but must not read as either measurements or as attempts that recorded nothing.
  it("separates usage counted without a recorded source from attempts with no usage at all", () => {
    const totals = summarizeAttempts([
      { status: "success", usage_source: "provider", n: 2, prompt: 50, completion: 10 },
      { status: "success", usage_source: null, n: 59, prompt: 308735, completion: 81592 },
      { status: "failed", usage_source: "none", n: 2, prompt: 0, completion: 0 },
    ]);
    expect(totals.unknownUsageAttempts).toBe(61);
    expect(totals.usageCountedWithoutSourceAttempts).toBe(59);
    expect(totals.promptTokens).toBe(308785);
  });

  it("states the source rule in one sentence the UI can show verbatim", () => {
    expect(ACCOUNTING_NOTE).toContain("provider_attempts");
    expect(ACCOUNTING_NOTE).toContain("never added together");
  });
});
