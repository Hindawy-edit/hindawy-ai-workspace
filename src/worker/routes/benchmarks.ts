import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { audit } from "../events";
import { all, parseJson } from "../db";
import { toEndpoint } from "../registry/team";
import {
  coverage,
  createRun,
  getRun,
  getSuite,
  listCases,
  listRoleWeights,
  listRuns,
  listSuites,
  roleWeights,
  runResults,
  setFeedback,
  setRoleWeights,
  stepRun,
} from "../benchmark/runner";
import { DIMENSION_LABELS, RUN_DIMENSIONS, UNMEASURED_DIMENSIONS } from "../benchmark/scoring";

export const benchmarkRoutes = new Hono<AppEnv>();

function lifecycleOf(endpoint: Record<string, unknown>): string {
  return String(endpoint.lifecycle_status ?? "CANDIDATE");
}

benchmarkRoutes.get("/benchmarks", async (c) => {
  const env = c.env;
  const suites = await listSuites(env);
  const endpointRows = await all<Record<string, unknown>>(
    env.DB,
    `SELECT e.endpoint_id, e.canonical_model_id, e.provider_id, e.provider_model_id, e.enabled, e.status,
            e.billing_status, e.input_modalities, cm.display_name, cm.lifecycle_status
       FROM model_endpoints e JOIN canonical_models cm ON cm.canonical_model_id = e.canonical_model_id
      ORDER BY cm.display_name ASC, e.priority ASC`,
  );
  const endpoints = endpointRows.map((row) => ({
    ...toEndpoint(row),
    display_name: String(row.display_name ?? row.provider_model_id),
    lifecycle_status: lifecycleOf(row),
  }));
  const runs = await listRuns(env, 30);
  const matrix = await coverage(env);
  return c.json({
    suites,
    endpoints,
    runs,
    coverage: matrix.map((row) => ({
      suite_id: row.suite_id,
      endpoint_id: row.endpoint_id,
      benchmark_run_id: row.run.benchmark_run_id,
      weighted_score: row.run.weighted_score,
      recommendation: row.run.recommendation,
      status: row.run.status,
      created_at: row.run.created_at,
    })),
    weights: await listRoleWeights(env),
    dimensions: DIMENSION_LABELS,
    run_dimensions: RUN_DIMENSIONS,
    unmeasured_dimensions: UNMEASURED_DIMENSIONS,
  });
});

benchmarkRoutes.get("/benchmarks/suites/:id", async (c) => {
  const env = c.env;
  const suite = await getSuite(env, c.req.param("id"));
  const cases = await listCases(env, suite.suite_id);
  return c.json({
    suite,
    cases: cases.map((item) => ({ ...item, checks: parseJson<unknown[]>(item.checks, []) })),
  });
});

benchmarkRoutes.get("/benchmarks/runs", async (c) => {
  const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 40)));
  return c.json({ runs: await listRuns(c.env, limit) });
});

benchmarkRoutes.get("/benchmarks/runs/:id", async (c) => {
  const env = c.env;
  const benchRun = await getRun(env, c.req.param("id"));
  const suite = await getSuite(env, benchRun.suite_id);
  const results = await runResults(env, benchRun.benchmark_run_id);
  const cases = await listCases(env, benchRun.suite_id);
  const caseById = new Map(cases.map((item) => [item.case_id, item]));
  return c.json({
    run: benchRun,
    suite,
    weights: await roleWeights(env, suite.default_role),
    results: results.map((row) => ({
      ...row,
      dimension_scores: parseJson<Record<string, unknown>>(row.dimension_scores, {}),
      check_details: parseJson<unknown[]>(row.check_details, []),
      case: caseById.get(row.case_id) ?? null,
    })),
  });
});

benchmarkRoutes.post("/benchmarks/runs", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = (await c.req.json()) as { suite_id?: string; endpoint_id?: string };
  if (!body.suite_id || !body.endpoint_id) {
    throw new ApiError("invalid_request", "suite_id and endpoint_id are required", 400);
  }
  const endpoint = await all<Record<string, unknown>>(
    env.DB,
    `SELECT e.*, cm.lifecycle_status FROM model_endpoints e
       JOIN canonical_models cm ON cm.canonical_model_id = e.canonical_model_id
      WHERE e.endpoint_id = ?`,
    body.endpoint_id,
  );
  const row = endpoint[0];
  if (!row) throw ApiError.notFound("Endpoint");
  if (lifecycleOf(row) === "RETIRED") {
    throw new ApiError(
      "model_retired",
      "That model is retired and cannot be used for new work. Re-enable it first if you want it benchmarked again.",
      409,
    );
  }
  if (String(row.billing_status ?? "") === "paid") {
    throw new ApiError("paid_endpoint", "This endpoint is paid and stays locked in free-only mode.", 409);
  }
  const benchRun = await createRun(env, { suiteId: body.suite_id, endpointId: body.endpoint_id, createdBy: identity.email });
  await audit(env, "benchmark.run_created", identity.email, benchRun.benchmark_run_id, {
    suite_id: benchRun.suite_id,
    endpoint_id: benchRun.endpoint_id,
    provider_model_id: benchRun.provider_model_id,
  });
  return c.json({ run: benchRun });
});

benchmarkRoutes.post("/benchmarks/runs/:id/step", async (c) => {
  const env = c.env;
  const body = (await c.req.json().catch(() => ({}))) as { max_cases?: number };
  const maxCases = Math.min(5, Math.max(1, Number(body.max_cases ?? 3)));
  const result = await stepRun(env, c.req.param("id"), maxCases);
  return c.json(result);
});

benchmarkRoutes.post("/benchmarks/results/:id/feedback", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = (await c.req.json()) as { verdict?: string | null; note?: string | null };
  const verdict = body.verdict === "good" || body.verdict === "bad" ? body.verdict : null;
  await setFeedback(env, c.req.param("id"), verdict, body.note ?? null);
  await audit(env, "benchmark.feedback", identity.email, c.req.param("id"), { verdict });
  return c.json({ saved: true });
});

benchmarkRoutes.patch("/benchmarks/weights", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = (await c.req.json()) as { role_key?: string; weights?: Record<string, number> };
  if (!body.role_key || !body.weights) throw new ApiError("invalid_request", "role_key and weights are required", 400);
  const clean: Record<string, number> = {};
  for (const [key, value] of Object.entries(body.weights)) {
    const weight = Number(value);
    if (Number.isFinite(weight) && weight > 0) clean[key] = weight;
  }
  if (Object.keys(clean).length === 0) throw new ApiError("invalid_request", "At least one positive weight is required", 400);
  await setRoleWeights(env, body.role_key, clean);
  await audit(env, "benchmark.weights_changed", identity.email, body.role_key, { weights: clean });
  return c.json({ role_key: body.role_key, weights: clean });
});

/** Compare two runs of the same suite side by side. */
benchmarkRoutes.get("/benchmarks/compare", async (c) => {
  const env = c.env;
  const ids = String(c.req.query("runs") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 4);
  if (ids.length === 0) throw new ApiError("invalid_request", "Pass runs=<id>,<id>", 400);
  const out = [];
  for (const id of ids) {
    const benchRun = await getRun(env, id);
    const suite = await getSuite(env, benchRun.suite_id);
    const results = await runResults(env, id);
    out.push({
      run: benchRun,
      suite,
      weights: await roleWeights(env, suite.default_role),
      results: results.map((row) => ({
        case_id: row.case_id,
        status: row.status,
        latency_ms: row.latency_ms,
        dimension_scores: parseJson<Record<string, unknown>>(row.dimension_scores, {}),
      })),
    });
  }
  return c.json({ runs: out });
});
