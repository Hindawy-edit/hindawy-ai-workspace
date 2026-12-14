import { describe, expect, it } from "vitest";
import { CIRCUIT_FAILURE_THRESHOLD, PAUSE_COOLDOWN_MS, PROMOTION_SUCCESS_THRESHOLD, recordEndpointFailure, recordEndpointSuccess, releaseExpiredPauses, resumeEndpoint } from "../../src/worker/registry/circuit";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

/** Minimal endpoint row store: the breaker only reads and writes one row. */
function breakerEnv(initial: Partial<Record<string, unknown>> = {}) {
  const row: Record<string, unknown> = {
    endpoint_id: "ep_x",
    status: "free_active",
    enabled: 1,
    consecutive_failures: 0,
    consecutive_successes: 0,
    paused_reason: null,
    paused_at: null,
    ...initial,
  };
  const env = {
    DB: fakeDb((sql, params) => {
      if (sql.includes("consecutive_failures = consecutive_failures + 1")) {
        row.consecutive_failures = Number(row.consecutive_failures) + 1;
        row.consecutive_successes = 0;
        row.last_error = params[0];
        return undefined;
      }
      if (sql.includes("consecutive_successes = consecutive_successes + 1")) {
        row.consecutive_failures = 0;
        row.consecutive_successes = Number(row.consecutive_successes) + 1;
        row.health_status = "healthy";
        return undefined;
      }
      if (sql.includes("status = 'degraded_paused'")) {
        row.status = "degraded_paused";
        row.enabled = 0;
        row.paused_reason = params[0];
        row.paused_at = params[1];
        return undefined;
      }
      if (sql.includes("status = billing_status")) {
        row.status = "free_active";
        row.enabled = 1;
        row.consecutive_failures = 0;
        row.paused_reason = null;
        return undefined;
      }
      if (sql.includes("FROM model_endpoints")) return [row];
      return undefined;
    }).db,
  } as unknown as Env;
  return { env, row };
}

describe("endpoint circuit breaker", () => {
  it("counts a temporary failure without ever disabling the endpoint", async () => {
    // Change 2.5 (amended): repeated 503s are a bounded cooldown, not a permanent removal, so the
    // breaker records the failure and leaves the endpoint enabled for its recovery probe.
    const { env } = breakerEnv();
    for (let i = 1; i <= CIRCUIT_FAILURE_THRESHOLD + 2; i++) {
      const state = await recordEndpointFailure(env, "ep_x", "503 upstream overload");
      expect(state?.status).toBe("free_active");
      expect(state?.enabled).toBe(1);
      expect(state?.consecutive_failures).toBe(i);
    }
  });

  it("never promotes a paused endpoint on one passing check", async () => {
    const { env } = breakerEnv({ status: "degraded_paused", enabled: 0 });
    await recordEndpointSuccess(env, "ep_x");
    const blocked = await resumeEndpoint(env, "ep_x");
    expect(blocked.resumed).toBe(false);
    expect(blocked.reason).toContain(String(PROMOTION_SUCCESS_THRESHOLD));
  });

  it("resumes only after enough passes and an explicit request", async () => {
    const { env, row } = breakerEnv({ status: "degraded_paused", enabled: 0 });
    for (let i = 0; i < PROMOTION_SUCCESS_THRESHOLD; i++) await recordEndpointSuccess(env, "ep_x");
    expect(row.status).toBe("degraded_paused");
    const resumed = await resumeEndpoint(env, "ep_x");
    expect(resumed.resumed).toBe(true);
    expect(resumed.state?.status).toBe("free_active");
    expect(resumed.state?.enabled).toBe(1);
  });

  it("does not resume an endpoint that was not paused", async () => {
    const { env } = breakerEnv();
    const outcome = await resumeEndpoint(env, "ep_x");
    expect(outcome.resumed).toBe(false);
  });
});

describe("pause cooldown", () => {
  it("re-enables an endpoint paused longer than the cooldown, with the cutoff as the bound", async () => {
    const seen: { sql: string; params: unknown[] }[] = [];
    const env = {
      DB: fakeDb((sql, params) => {
        seen.push({ sql, params });
        return undefined;
      }).db,
    } as unknown as Env;
    const now = Date.parse("2026-12-07T12:00:00.000Z");
    await releaseExpiredPauses(env, now);
    const update = seen.find((s) => s.sql.includes("UPDATE model_endpoints") && s.sql.includes("degraded_paused"));
    expect(update).toBeTruthy();
    expect(update!.params[1]).toBe(new Date(now - PAUSE_COOLDOWN_MS).toISOString());
    expect(update!.sql).toContain("enabled = 1");
    expect(update!.sql).toContain("paused_at = NULL");
  });
});
