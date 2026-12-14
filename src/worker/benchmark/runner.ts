import type { Env } from "../env";
import { all, first, parseJson, run } from "../db";
import { nowIso, prefixed } from "../lib/ids";
import { getProvider } from "../providers";
import type { ContentPart } from "../providers/types";
import { FIXTURES, type BenchmarkFixture } from "./fixtures.generated";
import { ProviderError } from "../providers/types";
import { reserveCall, settleCall } from "../quota";
import { recordEndpointFailure, recordEndpointSuccess } from "../registry/circuit";
import { ApiError } from "../lib/errors";
import {
  type Check,
  type DimensionScores,
  latencyScore,
  median,
  mergeDimensionScores,
  parseChecks,
  parseWeights,
  quotaEfficiencyScore,
  recommend,
  scoreCase,
  weightedScore,
} from "./scoring";

export interface SuiteRow {
  suite_id: string;
  suite_key: string;
  name: string;
  capability: string;
  version: number;
  description: string;
  default_role: string;
  required_modality: string;
  min_cases: number;
  recommended_cases: number;
  cases_note: string;
  created_at: string;
}

export interface CaseRow {
  case_id: string;
  suite_id: string;
  case_key: string;
  version: number;
  title: string;
  instructions: string;
  input: string;
  checks: string;
  reference: string | null;
  modality: string;
  weight: number;
  /** Stable fixture reference (`sha256:<hash> <mime> <path>`), empty for text-only cases. */
  fixture: string;
  expected_evidence: string;
  rubric: string;
  acceptance: string;
}

export interface RunRow {
  benchmark_run_id: string;
  suite_id: string;
  endpoint_id: string;
  canonical_model_id: string | null;
  provider: string;
  provider_model_id: string;
  prompt_version: number;
  params: string;
  status: string;
  total_cases: number;
  scored_cases: number;
  skipped_cases: number;
  error_cases: number;
  weighted_score: number | null;
  availability: number | null;
  median_latency_ms: number | null;
  tokens_per_scored_case: number | null;
  recommendation: string | null;
  recommendation_reason: string | null;
  /** Set when the run stopped without finishing, e.g. quota exhaustion at a named case. */
  blocked_reason: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface ResultRow {
  result_id: string;
  benchmark_run_id: string;
  case_id: string;
  status: string;
  output: string | null;
  latency_ms: number | null;
  tokens_prompt: number | null;
  tokens_completion: number | null;
  dimension_scores: string;
  check_details: string;
  error: string | null;
  human_verdict: string | null;
  human_note: string | null;
  media_sent: number;
  created_at: string;
}

export async function listSuites(env: Env): Promise<(SuiteRow & { case_count: number; last_run: RunRow | null })[]> {
  const suites = await all<SuiteRow>(env.DB, "SELECT * FROM benchmark_suites ORDER BY suite_key ASC");
  const counts = await all<{ suite_id: string; c: number }>(env.DB, "SELECT suite_id, COUNT(*) AS c FROM benchmark_cases GROUP BY suite_id");
  const countBy = new Map(counts.map((row) => [row.suite_id, Number(row.c)]));
  const out: (SuiteRow & { case_count: number; last_run: RunRow | null })[] = [];
  for (const suite of suites) {
    const lastRun = await first<RunRow>(
      env.DB,
      "SELECT * FROM benchmark_runs WHERE suite_id = ? ORDER BY created_at DESC LIMIT 1",
      suite.suite_id,
    );
    out.push({ ...suite, case_count: countBy.get(suite.suite_id) ?? 0, last_run: lastRun ?? null });
  }
  return out;
}

export async function getSuite(env: Env, suiteId: string): Promise<SuiteRow> {
  const suite = await first<SuiteRow>(env.DB, "SELECT * FROM benchmark_suites WHERE suite_id = ?", suiteId);
  if (!suite) throw ApiError.notFound("Benchmark suite");
  return suite;
}

export async function listCases(env: Env, suiteId: string): Promise<CaseRow[]> {
  return all<CaseRow>(env.DB, "SELECT * FROM benchmark_cases WHERE suite_id = ? ORDER BY case_key ASC", suiteId);
}

export async function listRuns(env: Env, limit = 40): Promise<RunRow[]> {
  return all<RunRow>(env.DB, "SELECT * FROM benchmark_runs ORDER BY created_at DESC LIMIT ?", limit);
}

export async function getRun(env: Env, runId: string): Promise<RunRow> {
  const row = await first<RunRow>(env.DB, "SELECT * FROM benchmark_runs WHERE benchmark_run_id = ?", runId);
  if (!row) throw ApiError.notFound("Benchmark run");
  return row;
}

export async function runResults(env: Env, runId: string): Promise<ResultRow[]> {
  return all<ResultRow>(
    env.DB,
    "SELECT * FROM benchmark_results WHERE benchmark_run_id = ? ORDER BY created_at ASC",
    runId,
  );
}

export async function roleWeights(env: Env, roleKey: string): Promise<Record<string, number>> {
  const row = await first<{ weights: string }>(env.DB, "SELECT weights FROM benchmark_role_weights WHERE role_key = ?", roleKey);
  return parseWeights(row?.weights ?? null);
}

export async function listRoleWeights(env: Env): Promise<{ role_key: string; weights: Record<string, number>; note: string }[]> {
  const rows = await all<{ role_key: string; weights: string; note: string }>(
    env.DB,
    "SELECT role_key, weights, note FROM benchmark_role_weights ORDER BY role_key ASC",
  );
  return rows.map((row) => ({ role_key: row.role_key, weights: parseWeights(row.weights), note: row.note }));
}

export async function setRoleWeights(env: Env, roleKey: string, weights: Record<string, number>): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO benchmark_role_weights (role_key, weights, note, updated_at) VALUES (?, ?, '', ?)
     ON CONFLICT (role_key) DO UPDATE SET weights = excluded.weights, updated_at = excluded.updated_at`,
    roleKey,
    JSON.stringify(weights),
    nowIso(),
  );
}

function modalities(endpoint: { input_modalities?: string[] | string }): string[] {
  const raw = endpoint.input_modalities;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw) return parseJson<string[]>(raw, []);
  return ["text"];
}

export async function createRun(
  env: Env,
  input: { suiteId: string; endpointId: string; createdBy: string | null; params?: Record<string, unknown> },
): Promise<RunRow> {
  const suite = await getSuite(env, input.suiteId);
  const endpoint = await first<Record<string, unknown>>(
    env.DB,
    "SELECT * FROM model_endpoints WHERE endpoint_id = ?",
    input.endpointId,
  );
  if (!endpoint) throw ApiError.notFound("Endpoint");
  const cases = await listCases(env, suite.suite_id);
  if (cases.length === 0) {
    throw new ApiError(
      "suite_has_no_cases",
      "This suite has no authored cases yet, so it cannot produce a score. " + suite.cases_note,
      409,
    );
  }
  const id = prefixed("brun");
  const params = input.params ?? { temperature: 0, max_tokens: 1200 };
  await run(
    env.DB,
    `INSERT INTO benchmark_runs (benchmark_run_id, suite_id, endpoint_id, canonical_model_id, provider, provider_model_id,
       prompt_version, params, status, total_cases, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
    id,
    suite.suite_id,
    input.endpointId,
    String(endpoint.canonical_model_id ?? ""),
    String(endpoint.provider_id),
    String(endpoint.provider_model_id),
    suite.version,
    JSON.stringify(params),
    cases.length,
    input.createdBy,
    nowIso(),
  );
  return getRun(env, id);
}

interface CaseFixture {
  key: string;
  sha256: string;
  mime: string;
  path: string;
}

function parseFixture(raw: string | null | undefined): CaseFixture | null {
  if (!raw) return null;
  const parsed = parseJson<Partial<CaseFixture>>(raw, {});
  if (!parsed.key || !parsed.sha256) return null;
  return { key: String(parsed.key), sha256: String(parsed.sha256), mime: String(parsed.mime ?? ""), path: String(parsed.path ?? "") };
}

/**
 * The fixture bytes a case must be scored against, or the reason it cannot be sent.
 *
 * A case is only runnable when the deployment carries the exact fixture its case row names, and
 * only image input can be transmitted by the adapters in this build. Anything else is skipped
 * rather than scored, so a suite can never look capable on media that never arrived.
 */
function fixtureForCase(item: CaseRow): { fixture: BenchmarkFixture; error: null } | { fixture: null; error: string } {
  if (item.modality === "text") return { fixture: null, error: "text case" };
  if (item.modality !== "image") {
    return { fixture: null, error: "No adapter in this build can send " + item.modality + " input, so this case is not scored." };
  }
  const ref = parseFixture(item.fixture);
  if (!ref) return { fixture: null, error: "Case has no fixture reference." };
  const fixture = FIXTURES[ref.key];
  if (!fixture) return { fixture: null, error: "Fixture " + ref.key + " is not embedded in this deployment." };
  if (fixture.sha256 !== ref.sha256) {
    return { fixture: null, error: "Fixture " + ref.key + " hash mismatch: case expects " + ref.sha256.slice(0, 12) + ", deployment has " + fixture.sha256.slice(0, 12) + "." };
  }
  return { fixture, error: null };
}

function caseContent(item: CaseRow, fixture: BenchmarkFixture | null): string | ContentPart[] {
  if (!fixture) return item.input;
  return [
    { type: "text", text: item.input },
    { type: "image_url", image_url: { url: "data:" + fixture.mime + ";base64," + fixture.base64 } },
  ];
}

function wantsJson(checks: Check[]): boolean {
  return checks.some((check) => check.type === "json_object" || check.type === "json_array");
}

/**
 * Runs the next batch of cases. Batched on purpose: a Worker request should not sit through a
 * whole suite, and a quota error mid-suite must be recorded, not swallowed.
 */
export interface StepOutcome {
  run: RunRow;
  executed: number;
  done: boolean;
  /** Present when the run stopped early and can be resumed: the quota error that stopped it. */
  blocked: string | null;
}

export async function stepRun(env: Env, runId: string, maxCases = 3): Promise<StepOutcome> {
  const benchRun = await getRun(env, runId);
  if (benchRun.status === "complete" || benchRun.status === "failed") {
    return { run: benchRun, executed: 0, done: true, blocked: null };
  }
  const suite = await getSuite(env, benchRun.suite_id);
  const cases = await listCases(env, benchRun.suite_id);
  const existing = await runResults(env, runId);
  const done = new Set(existing.map((row) => row.case_id));
  const pending = cases.filter((item) => !done.has(item.case_id)).slice(0, Math.max(1, maxCases));

  const endpoint = await first<Record<string, unknown>>(env.DB, "SELECT * FROM model_endpoints WHERE endpoint_id = ?", benchRun.endpoint_id);
  const supported = modalities(endpoint ?? {});
  const adapter = getProvider(env, benchRun.provider);
  const params = parseJson<{ temperature?: number; max_tokens?: number }>(benchRun.params, {});
  let executed = 0;
  let quotaStop: string | null = null;
  let quotaCase: string | null = null;

  // A run resumed after quota exhaustion goes back to running; its blocked reason is cleared so the
  // card never shows a stale stop once work has restarted.
  if (benchRun.status === "queued" || benchRun.status === "quota_blocked") {
    await run(env.DB, "UPDATE benchmark_runs SET status = 'running', blocked_reason = NULL WHERE benchmark_run_id = ?", runId);
  }

  for (const item of pending) {
    const checks = parseChecks(item.checks);
    const needs = item.modality === "text" ? "text" : item.modality;
    if (needs !== "text" && !supported.includes(needs)) {
      await insertResult(env, runId, item.case_id, {
        status: "skipped_unsupported",
        error: "Endpoint does not accept " + needs + " input",
      });
      executed++;
      continue;
    }
    const resolved = fixtureForCase(item);
    if (resolved.error && item.modality !== "text") {
      await insertResult(env, runId, item.case_id, { status: "skipped_unsupported", error: resolved.error });
      executed++;
      continue;
    }
    const mediaSent = resolved.fixture !== null;
    // The reservation is taken before the provider call and outside the provider try/catch: a quota
    // refusal is not a case failure, so it must stop the run in a resumable state instead of
    // escaping stepRun and leaving the run stuck in `running` forever.
    let reservation: { id: string };
    try {
      reservation = await reserveCall(env, benchRun.provider, benchRun.provider_model_id, null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error reserving a provider call";
      if (!(err instanceof ApiError && err.code === "quota_exhausted")) {
        await run(
          env.DB,
          "UPDATE benchmark_runs SET status = 'failed', blocked_reason = ?, finished_at = ? WHERE benchmark_run_id = ?",
          message.slice(0, 300),
          nowIso(),
          runId,
        );
        return { run: await getRun(env, runId), executed, done: true, blocked: null };
      }
      // No result row for this case: it stays pending, so the same case runs once quota is back.
      quotaStop = message;
      quotaCase = item.case_key;
      break;
    }
    const startedAt = Date.now();
    try {
      const result = await adapter.chat({
        model: benchRun.provider_model_id,
        messages: [
          { role: "system", content: item.instructions },
          { role: "user", content: caseContent(item, resolved.fixture) },
        ],
        temperature: params.temperature ?? 0,
        maxTokens: params.max_tokens ?? 1200,
        json: wantsJson(checks),
      });
      const latency = result.latencyMs || Date.now() - startedAt;
      await settleCall(env, reservation.id, {
        status: "success",
        latencyMs: latency,
        tokensPrompt: result.usage.prompt,
        tokensCompletion: result.usage.completion,
      });
      await recordEndpointSuccess(env, benchRun.endpoint_id);
      const scored = scoreCase(result.text, checks);
      await insertResult(env, runId, item.case_id, {
        status: scored.passed ? "passed" : "failed",
        output: result.text.slice(0, 20000),
        latencyMs: latency,
        tokensPrompt: result.usage.prompt,
        tokensCompletion: result.usage.completion,
        dimensions: scored.dimensions,
        details: scored.details,
        mediaSent,
      });
      executed++;
    } catch (err) {
      const latency = Date.now() - startedAt;
      const message = err instanceof Error ? err.message : "Unknown provider error";
      const httpStatus = err instanceof ProviderError ? err.status : null;
      const quota = err instanceof ApiError && err.code === "quota_exhausted";
      await settleCall(env, reservation.id, {
        status: quota ? "quota_error" : "failed",
        httpStatus,
        latencyMs: latency,
      });
      if (httpStatus && httpStatus >= 500) await recordEndpointFailure(env, benchRun.endpoint_id, message);
      await insertResult(env, runId, item.case_id, { status: "error", error: message.slice(0, 500), latencyMs: latency });
      executed++;
      if (quota) {
        quotaStop = message;
        break;
      }
    }
  }

  const refreshed = await runResults(env, runId);
  const scoredCount = refreshed.filter((row) => row.status === "passed" || row.status === "failed").length;
  const skipped = refreshed.filter((row) => row.status === "skipped_unsupported").length;
  const errors = refreshed.filter((row) => row.status === "error").length;
  const remaining = cases.length - refreshed.length;
  const blocked = quotaStop !== null;
  const finished = !blocked && remaining <= 0;
  const blockedReason = blocked
    ? "Stopped before case " + (quotaCase ?? "?") + ": " + quotaStop + " The run is resumable; step it again once quota resets."
    : null;
  await run(
    env.DB,
    "UPDATE benchmark_runs SET scored_cases = ?, skipped_cases = ?, error_cases = ?, status = ?, blocked_reason = ? WHERE benchmark_run_id = ?",
    scoredCount,
    skipped,
    errors,
    blocked ? "quota_blocked" : finished ? "complete" : "running",
    blockedReason,
    runId,
  );
  if (finished) {
    await finalizeRun(env, runId, suite);
  }
  return { run: await getRun(env, runId), executed, done: finished || blocked, blocked: quotaStop };
}

async function insertResult(
  env: Env,
  runId: string,
  caseId: string,
  input: {
    status: string;
    output?: string;
    latencyMs?: number;
    tokensPrompt?: number;
    tokensCompletion?: number;
    dimensions?: DimensionScores;
    details?: unknown;
    error?: string;
    mediaSent?: boolean;
  },
): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO benchmark_results (result_id, benchmark_run_id, case_id, status, output, latency_ms, tokens_prompt,
       tokens_completion, dimension_scores, check_details, error, media_sent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (benchmark_run_id, case_id) DO NOTHING`,
    prefixed("bres"),
    runId,
    caseId,
    input.status,
    input.output ?? null,
    input.latencyMs ?? null,
    input.tokensPrompt ?? 0,
    input.tokensCompletion ?? 0,
    JSON.stringify(input.dimensions ?? {}),
    JSON.stringify(input.details ?? []),
    input.error ?? null,
    input.mediaSent ? 1 : 0,
    nowIso(),
  );
}

async function finalizeRun(env: Env, runId: string, suite: SuiteRow): Promise<void> {
  const results = await runResults(env, runId);
  const scoredRows = results.filter((row) => row.status === "passed" || row.status === "failed");
  const scores: DimensionScores = {};
  for (const row of scoredRows) mergeDimensionScores(scores, parseJson<DimensionScores>(row.dimension_scores, {}));
  const attempted = scoredRows.length + results.filter((row) => row.status === "error").length;
  const availability = attempted === 0 ? null : Math.round((scoredRows.length / attempted) * 1000) / 10;
  const latency = median(results.map((row) => Number(row.latency_ms ?? 0)).filter((value) => value > 0));
  const completionTokens = scoredRows.reduce((sum, row) => sum + Number(row.tokens_completion ?? 0), 0);
  const tokensPerCase = scoredRows.length === 0 ? null : Math.round(completionTokens / scoredRows.length);

  const latencyValue = latencyScore(latency);
  const availabilityValue = availability;
  const quotaValue = quotaEfficiencyScore(tokensPerCase);
  if (latencyValue !== null) scores.latency = { passed: 1, total: 1, score: latencyValue };
  if (availabilityValue !== null) scores.availability = { passed: 1, total: 1, score: availabilityValue };
  if (quotaValue !== null) scores.quota_efficiency = { passed: 1, total: 1, score: quotaValue };

  const weights = await roleWeights(env, suite.default_role);
  const weighted = weightedScore(scores, weights);

  const incumbent = await first<RunRow & { display_name: string }>(
    env.DB,
    `SELECT r.*, cm.display_name FROM benchmark_runs r
       JOIN canonical_models cm ON cm.canonical_model_id = r.canonical_model_id
      WHERE r.suite_id = ? AND r.status = 'complete' AND r.weighted_score IS NOT NULL
        AND r.benchmark_run_id <> ? AND cm.lifecycle_status = 'ACTIVE_VERIFIED'
      ORDER BY r.weighted_score DESC LIMIT 1`,
    suite.suite_id,
    runId,
  );

  const status = scoredRows.length === 0 ? "failed" : "complete";
  const verdict = recommend({
    status,
    scoredCases: scoredRows.length,
    minCases: suite.min_cases,
    recommendedCases: suite.recommended_cases,
    availability,
    weighted,
    incumbentWeighted: incumbent?.weighted_score ?? null,
    incumbentName: incumbent?.display_name ?? null,
  });
  // A run that did not attempt every case can never read as a promotion recommendation: the
  // verdict is reported as-is, but the reason says what is missing.
  const suiteCases = (await listCases(env, suite.suite_id)).length;
  const reason =
    results.length >= suiteCases
      ? verdict.reason
      : verdict.reason + " Only " + results.length + " of " + suiteCases + " cases were attempted, so this is not a full-suite result.";

  await run(
    env.DB,
    `UPDATE benchmark_runs SET status = ?, scored_cases = ?, weighted_score = ?, availability = ?,
       median_latency_ms = ?, tokens_per_scored_case = ?, recommendation = ?, recommendation_reason = ?,
       finished_at = ? WHERE benchmark_run_id = ?`,
    status,
    scoredRows.length,
    weighted,
    availability,
    latency,
    tokensPerCase,
    verdict.code,
    reason,
    nowIso(),
    runId,
  );
}

export async function setFeedback(
  env: Env,
  resultId: string,
  verdict: "good" | "bad" | null,
  note: string | null,
): Promise<void> {
  const row = await first<{ result_id: string }>(env.DB, "SELECT result_id FROM benchmark_results WHERE result_id = ?", resultId);
  if (!row) throw ApiError.notFound("Benchmark result");
  await run(
    env.DB,
    "UPDATE benchmark_results SET human_verdict = ?, human_note = ? WHERE result_id = ?",
    verdict,
    note,
    resultId,
  );
}

/** Latest complete run per endpoint for the coverage matrix; suites never run stay absent. */
export async function coverage(env: Env): Promise<{ suite_id: string; endpoint_id: string; run: RunRow }[]> {
  const rows = await all<RunRow>(
    env.DB,
    `SELECT r.* FROM benchmark_runs r
      WHERE r.created_at = (SELECT MAX(x.created_at) FROM benchmark_runs x
                             WHERE x.suite_id = r.suite_id AND x.endpoint_id = r.endpoint_id)`,
  );
  return rows.map((row) => ({ suite_id: row.suite_id, endpoint_id: row.endpoint_id, run: row }));
}
