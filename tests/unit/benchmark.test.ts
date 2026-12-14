import { describe, expect, it } from "vitest";
import {
  latencyScore,
  parseWeights,
  quotaEfficiencyScore,
  recommend,
  runCheck,
  scoreCase,
  weightedScore,
  type Check,
  type DimensionScores,
} from "../../src/worker/benchmark/scoring";

describe("benchmark checks", () => {
  it("checks JSON keys and ignores code fences", () => {
    const check: Check = { dimension: "structured_output", type: "json_object", keys: ["a", "b"] };
    expect(runCheck('```json\n{"a":1,"b":2}\n```', check).passed).toBe(true);
    expect(runCheck('{"a":1}', check).passed).toBe(false);
  });

  it("counts citations and bullets from the output", () => {
    const output = "- first point https://a.example/x\n- second point https://b.example/y";
    expect(runCheck(output, { dimension: "groundedness", type: "citations", min: 2 }).passed).toBe(true);
    expect(runCheck(output, { dimension: "completeness", type: "bullets", min: 2 }).passed).toBe(true);
    expect(runCheck(output, { dimension: "completeness", type: "bullets", min: 3 }).passed).toBe(false);
  });

  it("measures Arabic script ratio and latin-only output", () => {
    expect(runCheck("المشروع اتحدث والاطلاق في مارس", { dimension: "instruction_adherence", type: "arabic_ratio", min: 0.85 }).passed).toBe(true);
    expect(runCheck("The project timeline is updated", { dimension: "instruction_adherence", type: "arabic_ratio", min: 0.85 }).passed).toBe(false);
    expect(runCheck("The system must comply with PCI DSS before launch", { dimension: "instruction_adherence", type: "latin_only" }).passed).toBe(true);
  });

  it("fails a case when any check fails and keeps per-dimension tallies", () => {
    const checks: Check[] = [
      { dimension: "correctness", type: "contains_any", values: ["65535"] },
      { dimension: "instruction_adherence", type: "max_words", value: 5 },
    ];
    const scored = scoreCase("function parsePort(v) { return v > 65535 ? null : v } and a lot more words here", checks);
    expect(scored.passed).toBe(false);
    expect(scored.dimensions.correctness.score).toBe(100);
    expect(scored.dimensions.instruction_adherence.score).toBe(0);
  });
});

describe("benchmark weighting", () => {
  const scores: DimensionScores = {
    correctness: { passed: 4, total: 5, score: 80 },
    groundedness: { passed: 5, total: 5, score: 100 },
    latency: { passed: 1, total: 1, score: 60 },
  };

  it("weights only measured dimensions and normalizes by their weights", () => {
    const weights = parseWeights('{"correctness":0.5,"groundedness":0.5,"modality_quality":0.9}');
    expect(weightedScore(scores, weights)).toBe(90);
  });

  it("returns null when nothing measured is weighted", () => {
    expect(weightedScore(scores, parseWeights('{"modality_quality":1}'))).toBeNull();
  });

  it("maps latency and token use to fixed scores", () => {
    expect(latencyScore(1200)).toBe(100);
    expect(latencyScore(7000)).toBe(60);
    expect(latencyScore(null)).toBeNull();
    expect(quotaEfficiencyScore(500)).toBe(100);
    expect(quotaEfficiencyScore(9000)).toBe(35);
  });
});

describe("promotion recommendation", () => {
  const base = {
    status: "complete",
    scoredCases: 22,
    minCases: 5,
    recommendedCases: 15,
    availability: 100,
    weighted: 80,
    incumbentWeighted: 70,
  };

  it("never promotes an unfinished or tiny run", () => {
    expect(recommend({ ...base, status: "running" }).code).toBe("NEEDS MORE TESTS");
    expect(recommend({ ...base, scoredCases: 3 }).code).toBe("NEEDS MORE TESTS");
  });

  it("rejects poor availability or a low score", () => {
    expect(recommend({ ...base, availability: 60 }).code).toBe("REJECT");
    expect(recommend({ ...base, weighted: 40 }).code).toBe("REJECT");
  });

  it("keeps a candidate as fallback when no incumbent is scored", () => {
    expect(recommend({ ...base, incumbentWeighted: null }).code).toBe("KEEP AS FALLBACK");
  });

  it("promotes only with the full case count and high availability", () => {
    expect(recommend(base).code).toBe("PROMOTE");
    expect(recommend({ ...base, scoredCases: 8 }).code).toBe("KEEP AS FALLBACK");
  });

  it("keeps the incumbent when the candidate is clearly worse or equal", () => {
    expect(recommend({ ...base, weighted: 60 }).code).toBe("KEEP");
    expect(recommend({ ...base, weighted: 71 }).code).toBe("KEEP AS FALLBACK");
  });
});
