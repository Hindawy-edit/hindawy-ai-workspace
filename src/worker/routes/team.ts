import { Hono } from "hono";
import { all, first, run } from "../db";
import { nowIso, prefixed } from "../lib/ids";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import { audit } from "../events";
import { endpointPatchSchema, settingPatchSchema } from "../../shared/schemas";
import { accountLimits, getSetting, listTeam, patchEndpoint, setSetting, testEndpoint } from "../registry/team";
import { circuitState, recordEndpointFailure, recordEndpointSuccess, resumeEndpoint } from "../registry/circuit";
import { usageSnapshot } from "../quota";
import { hydrogenSettings, hydrogenUsageToday } from "../routing/hydrogen";
import { FREE_ONLY_POLICY, HYDROGEN_HARD_MAX } from "../routing/policy";

export const teamRoutes = new Hono<AppEnv>();

const SETTING_KEYS = new Set(["provider_data_consent"]);

teamRoutes.get("/model-team", async (c) => {
  const env = c.env;
  const models = await listTeam(env);
  const hydrogen = hydrogenSettings(env);
  return c.json({
    models,
    accounts: accountLimits(),
    usage: await usageSnapshot(env),
    consent: {
      value: (await getSetting(env, "provider_data_consent")) ?? "unknown",
      note: (await getSetting(env, "provider_data_consent_note")) ?? "",
    },
    paid_calls_enabled: false,
    policy: FREE_ONLY_POLICY,
    hydrogen: {
      enabled: hydrogen.enabled,
      max_calls_per_run: hydrogen.maxCallsPerRun,
      hard_max: HYDROGEN_HARD_MAX,
      used_last_24h: await hydrogenUsageToday(env),
    },
  });
});

teamRoutes.patch("/model-team/endpoints/:id", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = endpointPatchSchema.parse(await c.req.json());
  const endpoint = await patchEndpoint(env, c.req.param("id"), body);
  await audit(env, "endpoint.policy_changed", identity.email, c.req.param("id"), body as Record<string, unknown>);
  return c.json({ endpoint });
});

teamRoutes.post("/model-team/endpoints/:id/test", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const result = await testEndpoint(env, c.req.param("id"));
  await audit(env, "endpoint.tested", identity.email, c.req.param("id"), { status: result.status });
  return c.json(result);
});

/**
 * Manual health check result recording and an explicit resume. A passing check is not a
 * promotion: the endpoint stays paused until the owner resumes it after enough passes.
 */
teamRoutes.post("/model-team/endpoints/:id/health-check", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const id = c.req.param("id");
  const result = await testEndpoint(env, id);
  if (result.status === "passed") await recordEndpointSuccess(env, id);
  else if (result.status === "failed") await recordEndpointFailure(env, id, result.detail);
  await audit(env, "endpoint.health_check", identity.email, id, { status: result.status });
  return c.json({ ...result, circuit: await circuitState(env, id) });
});

teamRoutes.post("/model-team/endpoints/:id/resume", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const id = c.req.param("id");
  const outcome = await resumeEndpoint(env, id);
  await audit(env, "endpoint.resume_requested", identity.email, id, { resumed: outcome.resumed, reason: outcome.reason });
  return c.json(outcome);
});

const LIFECYCLE_STATES = new Set([
  "ACTIVE_VERIFIED",
  "PAUSED",
  "CANDIDATE",
  "LOCKED_PAID",
  "BACKGROUND_SERVICE",
  "RETIRED",
]);

/**
 * Owner lifecycle change. Every change is recorded in model_lifecycle_history first, so a wrong
 * move can be rolled back with evidence instead of guesswork.
 */
teamRoutes.patch("/model-team/models/:id/lifecycle", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const id = c.req.param("id");
  const body = (await c.req.json()) as { status?: string; reason?: string };
  const status = String(body.status ?? "").toUpperCase();
  if (!LIFECYCLE_STATES.has(status)) {
    throw new ApiError("invalid_status", "Unknown lifecycle state: " + status, 400);
  }
  const model = await first<{ canonical_model_id: string; display_name: string; lifecycle_status: string }>(
    env.DB,
    "SELECT canonical_model_id, display_name, lifecycle_status FROM canonical_models WHERE canonical_model_id = ?",
    id,
  );
  if (!model) throw ApiError.notFound("Model");
  const previous = String(model.lifecycle_status ?? "CANDIDATE");
  await run(
    env.DB,
    "INSERT INTO model_lifecycle_history (id, canonical_model_id, previous_status, new_status, reason, changed_at) VALUES (?, ?, ?, ?, ?, ?)",
    prefixed("mlh"),
    id,
    previous,
    status,
    String(body.reason ?? "owner action"),
    nowIso(),
  );
  await run(env.DB, "UPDATE canonical_models SET lifecycle_status = ? WHERE canonical_model_id = ?", status, id);
  await audit(env, "model.lifecycle_changed", identity.email, id, { previous, status });
  return c.json({ model_id: id, display_name: model.display_name, previous, status });
});

teamRoutes.get("/model-team/models/:id/lifecycle-history", async (c) => {
  const rows = await all<Record<string, unknown>>(
    c.env.DB,
    "SELECT previous_status, new_status, reason, changed_at FROM model_lifecycle_history WHERE canonical_model_id = ? ORDER BY changed_at DESC LIMIT 50",
    c.req.param("id"),
  );
  return c.json({ history: rows });
});

teamRoutes.get("/settings", async (c) => {
  const env = c.env;
  return c.json({
    provider_data_consent: (await getSetting(env, "provider_data_consent")) ?? "unknown",
    provider_data_consent_note: (await getSetting(env, "provider_data_consent_note")) ?? "",
  });
});

teamRoutes.patch("/settings", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = settingPatchSchema.parse(await c.req.json());
  if (!SETTING_KEYS.has(body.key)) throw new ApiError("unknown_setting", "That setting cannot be changed here.", 400);
  await setSetting(env, body.key, body.value);
  await audit(env, "setting.changed", identity.email, body.key, { value: body.value });
  return c.json({ key: body.key, value: body.value });
});
