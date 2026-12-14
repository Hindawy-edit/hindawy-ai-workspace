import { describe, expect, it } from "vitest";
import { deliveryStatus, parseQualityScore } from "../../src/worker/agents/deliver";

const pass = { verdict: "pass" as const, review: "Verdict: pass" };
const skipped = {
  verdict: "skipped" as const,
  review: "the reviewer agent is disabled",
  skipped: true,
};

describe("parseQualityScore", () => {
  it("reads a score and a note from JSON, even with text around it", () => {
    expect(parseQualityScore('Here you go: {"score": 7, "notes": "clear but thin sources"}')).toEqual({
      score: 7,
      notes: "clear but thin sources",
    });
  });

  it("accepts a numeric string and clamps out-of-range scores", () => {
    expect(parseQualityScore('{"score": "6"}')?.score).toBe(6);
    expect(parseQualityScore('{"score": 42}')?.score).toBe(10);
    expect(parseQualityScore('{"score": -3}')?.score).toBe(0);
  });

  it("returns null rather than inventing a score", () => {
    expect(parseQualityScore("Verdict: pass, looks good")).toBeNull();
    expect(parseQualityScore('{"notes": "no number"}')).toBeNull();
    expect(parseQualityScore("{not json}")).toBeNull();
  });
});

describe("deliveryStatus", () => {
  it("reports a run complete only when every task completed", () => {
    const { partial, footer } = deliveryStatus({ taskCount: 3, incomplete: [], review: pass });
    expect(partial).toBe(false);
    expect(footer).toContain("**Status: complete.** 3 task(s) ran;");
    expect(footer).toContain("review verdict: pass.");
  });

  it("treats a blocked task as incomplete work instead of dropping it", () => {
    const { partial, footer } = deliveryStatus({
      taskCount: 3,
      incomplete: [{ title: "Analyze scene one", status: "blocked" }],
      review: pass,
    });
    expect(partial).toBe(true);
    expect(footer).toContain("**Status: partial.**");
    expect(footer).toContain("Analyze scene one (blocked)");
  });

  it("counts queued, waiting, revision_required and failed tasks too", () => {
    const { partial, footer } = deliveryStatus({
      taskCount: 5,
      incomplete: [
        { title: "A", status: "queued" },
        { title: "B", status: "waiting" },
        { title: "C", status: "revision_required" },
        { title: "D", status: "failed" },
      ],
      review: pass,
    });
    expect(partial).toBe(true);
    for (const fragment of ["A (queued)", "B (waiting)", "C (revision_required)", "D (failed)"]) {
      expect(footer).toContain(fragment);
    }
    expect(footer).toContain("4 task(s) did not complete");
  });

  it("never reports a skipped review as a passing one", () => {
    const { partial, footer } = deliveryStatus({ taskCount: 2, incomplete: [], review: skipped });
    expect(partial).toBe(false);
    expect(footer).toContain("no independent review ran");
    expect(footer).toContain("the reviewer agent is disabled");
    expect(footer.match(/no independent review ran/gi)).toHaveLength(1);
    expect(footer).not.toContain("verdict: pass");
    expect(footer).not.toContain("verdict: skipped");
  });

  it("keeps the review state visible when the run is also partial", () => {
    const { footer } = deliveryStatus({
      taskCount: 2,
      incomplete: [{ title: "Analyze scene two", status: "blocked" }],
      review: skipped,
    });
    expect(footer).toContain("Status: partial");
    expect(footer).toContain("Analyze scene two (blocked)");
    expect(footer).toContain("no independent review ran");
  });

  it("shows the independent quality score when one was produced", () => {
    const { footer } = deliveryStatus({
      taskCount: 2,
      incomplete: [],
      review: { verdict: "pass", review: "Verdict: pass", quality: { score: 8, notes: "solid" } },
    });
    expect(footer).toContain("review verdict: pass.");
    expect(footer).toContain("quality score: 8/10.");
  });

  it("says nothing about quality when no evaluator scored the work", () => {
    const { footer } = deliveryStatus({ taskCount: 2, incomplete: [], review: pass });
    expect(footer).not.toContain("quality score");
  });
});
