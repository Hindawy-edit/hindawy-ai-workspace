import { describe, expect, it } from "vitest";
import type { Env } from "../../src/worker/env";
import { stepRun } from "../../src/worker/benchmark/runner";
import { fakeDb } from "../helpers/fakeD1";

const RUN_ID = "brun_test_1";
const SUITE_ID = "suite_test";

const suite = {
  suite_id: SUITE_ID,
  suite_key: "T",
  name: "Test suite",
  capability: "text",
  version: 1,
  description: "",
  default_role: "researcher",
  required_modality: "text",
  min_cases: 1,
  recommended_cases: 2,
  cases_note: "",
  created_at: "2026-12-07T00:00:00.000Z",
};

const cases = [
  {
    case_id: "bc_1",
    suite_id: SUITE_ID,
    case_key: "first",
    version: 1,
    title: "First",
    instructions: "Answer.",
    input: "Say hi",
    checks: "[]",
    reference: null,
    modality: "text",
    weight: 1,
    fixture: "",
    expected_evidence: "",
    rubric: "",
    acceptance: "",
  },
  {
    case_id: "bc_2",
    suite_id: SUITE_ID,
    case_key: "second",
    version: 1,
    title: "Second",
    instructions: "Answer.",
    input: "Say hi again",
    checks: "[]",
    reference: null,
    modality: "text",
    weight: 1,
    fixture: "",
    expected_evidence: "",
    rubric: "",
    acceptance: "",
  },
];

const runRow = {
  benchmark_run_id: RUN_ID,
  suite_id: SUITE_ID,
  endpoint_id: "ep_1",
  canonical_model_id: "cm_1",
  provider: "openrouter",
  provider_model_id: "vendor/model:free",
  prompt_version: 1,
  params: "{}",
  status: "queued",
  total_cases: 2,
  scored_cases: 0,
  skipped_cases: 0,
  error_cases: 0,
  weighted_score: null,
  availability: null,
  median_latency_ms: null,
  tokens_per_scored_case: null,
  recommendation: null,
  recommendation_reason: null,
  blocked_reason: null,
  created_by: null,
  created_at: "2026-12-07T00:00:00.000Z",
  finished_at: null,
};

function envFor(options: { dayUsed: number; results?: unknown[] }) {
  const results: unknown[] = options.results ?? [];
  const state = { status: "queued", blocked: null as string | null };
  const { db, calls } = fakeDb((sql, params) => {
    if (sql.includes("UPDATE benchmark_runs SET scored_cases")) {
      state.status = String(params[3]);
      state.blocked = params[4] === null ? null : String(params[4]);
      return undefined;
    }
    if (sql.includes("blocked_reason = NULL")) {
      state.status = "running";
      state.blocked = null;
      return undefined;
    }
    if (sql.includes("FROM benchmark_runs WHERE benchmark_run_id")) {
      return [{ ...runRow, status: state.status, blocked_reason: state.blocked }];
    }
    if (sql.includes("FROM benchmark_suites")) return [suite];
    if (sql.includes("FROM benchmark_cases")) return cases;
    if (sql.includes("FROM benchmark_results")) return results;
    if (sql.includes("FROM model_endpoints")) return [{ input_modalities: '["text"]' }];
    // The provider pool is spent: the atomic reservation matches no row, exactly as D1 reports it.
    if (sql.replace(/\s+/g, " ").includes("UPDATE quota_buckets SET reserved = reserved + ?")) return { changes: 0 };
    if (sql.includes("COUNT(*) AS c")) {
      if (sql.includes("day = ?")) return [{ c: options.dayUsed }];
      return [{ c: 0 }];
    }
    if (sql.includes("FROM canonical_models")) return [];
    return undefined;
  });
  return { env: { DB: db } as unknown as Env, calls };
}

describe("benchmark quota handling", () => {
  it("stops a run in a resumable state instead of leaving it stuck in running", async () => {
    const { env, calls } = envFor({ dayUsed: 50 });
    const outcome = await stepRun(env, RUN_ID, 2);

    expect(outcome.blocked).toContain("limit");
    expect(outcome.done).toBe(true);
    expect(outcome.run.status).toBe("quota_blocked");

    const update = calls.find((call) => call.sql.includes("UPDATE benchmark_runs SET scored_cases"));
    expect(update, "the run status is written").toBeTruthy();
    expect(update?.sql).toContain("blocked_reason");
    expect(update?.params).toContain("quota_blocked");
    expect(String(update?.params?.[4])).toContain("first");

    // The case that hit the quota keeps no result row, so stepping the run again retries it.
    expect(calls.some((call) => call.sql.includes("INSERT INTO benchmark_results"))).toBe(false);
    expect(calls.some((call) => call.sql.includes("UPDATE benchmark_runs SET status = ?, scored_cases"))).toBe(false);
  });

  it("never finalizes a blocked run, so it cannot carry a promotion recommendation", async () => {
    const { env, calls } = envFor({ dayUsed: 50 });
    await stepRun(env, RUN_ID, 2);
    expect(calls.some((call) => call.sql.includes("recommendation = ?"))).toBe(false);
    expect(calls.some((call) => call.sql.includes("finished_at = ?"))).toBe(false);
  });

  it("clears the previous blocked reason when a blocked run is stepped again", async () => {
    const { env, calls } = envFor({ dayUsed: 50 });
    await stepRun(env, RUN_ID, 2);
    const reset = calls.find((call) => call.sql.includes("blocked_reason = NULL"));
    expect(reset, "the resume path clears the stale reason").toBeTruthy();
  });
});
