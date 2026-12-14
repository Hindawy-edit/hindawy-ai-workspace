import { describe, expect, it } from "vitest";
import { classifyProviderError, isReasoningWithoutContent } from "../../src/worker/providers/error_classes";
import { LEASE_MS, POOL_LANES, acquirePoolSlot, laneFor, poolUsage, releasePoolSlot } from "../../src/worker/routing/pool";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

/**
 * In-memory stand-in for pool_slot_registry. It applies the same rule the SQL does: a slot can be
 * claimed only when its lease is free or expired, and only one row is claimed per statement.
 */
function poolEnv() {
  const rows: { lane: string; slot_number: number; lease_id: string | null; owner_id: string | null; expires_at: number | null }[] = [];
  for (const lane of ["interactive", "background"] as const) {
    for (let i = 1; i <= POOL_LANES[lane]; i++) rows.push({ lane, slot_number: i, lease_id: null, owner_id: null, expires_at: null });
  }
  const env = {
    DB: fakeDb((sql, params) => {
      if (sql.includes("UPDATE pool_slot_registry") && sql.includes("RETURNING")) {
        const [, ownerId, expiresAt, poolName, lane, now] = params as [string, string | null, number, string, string, number];
        if (poolName !== "shared") return [];
        const free = rows
          .filter((r) => r.lane === lane && (r.lease_id === null || r.expires_at === null || Number(r.expires_at) < now))
          .sort((a, b) => a.slot_number - b.slot_number)[0];
        if (!free) return [];
        free.lease_id = String(params[0]);
        free.owner_id = ownerId;
        free.expires_at = Number(expiresAt);
        return [{ slot_number: free.slot_number, lease_id: free.lease_id }];
      }
      if (sql.includes("SET lease_id = NULL")) {
        const [poolName, lane, slotNumber, leaseId] = params as [string, string, number, string];
        if (poolName !== "shared") return undefined;
        const row = rows.find((r) => r.lane === lane && r.slot_number === Number(slotNumber) && r.lease_id === leaseId);
        if (row) {
          row.lease_id = null;
          row.owner_id = null;
          row.expires_at = null;
        }
        return undefined;
      }
      if (sql.includes("COUNT(*) AS c FROM pool_slot_registry")) {
        const [, lane, now] = params as [string, string, number];
        const leased = rows.filter((r) => r.lane === lane && r.lease_id !== null && r.expires_at !== null && Number(r.expires_at) >= now);
        return [{ c: leased.length }];
      }
      return undefined;
    }).db,
  } as unknown as Env;
  return { env, rows };
}

describe("provider error classes", () => {
  it("classifies a spent free quota as a provider switch, not a model failure", () => {
    const verdict = classifyProviderError(undefined, "openrouter daily free limit reached (35). Resets at 00:00 UTC.");
    expect(verdict.errorClass).toBe("B_quota");
    expect(verdict.switchProvider).toBe(true);
    expect(verdict.retriable).toBe(false);
    expect(verdict.countsTowardCircuit).toBe(false);
  });

  it("classifies a retired free slug as unavailable so the endpoint leaves routing", () => {
    const verdict = classifyProviderError(404, "This model is unavailable for free, use this slug instead: x/y");
    expect(verdict.errorClass).toBe("G_model_unavailable");
    expect(verdict.markUnavailable).toBe(true);
    expect(verdict.switchProvider).toBe(true);
  });

  it("classifies 429 as a rate limit that counts for failover but not for the breaker", () => {
    const verdict = classifyProviderError(429, "Too many requests");
    expect(verdict.errorClass).toBe("C_rate_limit");
    expect(verdict.switchProvider).toBe(true);
    expect(verdict.countsTowardCircuit).toBe(false);
  });

  it("counts 5xx and timeouts toward the circuit breaker", () => {
    expect(classifyProviderError(503, "Service unavailable").countsTowardCircuit).toBe(true);
    expect(classifyProviderError(504, "Gateway timeout").errorClass).toBe("D_timeout");
  });

  it("does not switch providers on a malformed request", () => {
    const verdict = classifyProviderError(400, "invalid request: messages must not be empty");
    expect(verdict.errorClass).toBe("E_bad_request");
    expect(verdict.switchProvider).toBe(false);
    expect(verdict.retriable).toBe(false);
  });

  it("recognises the reasoning-without-content case separately", () => {
    expect(isReasoningWithoutContent("OpenRouter returned reasoning but no content (raise max_tokens)")).toBe(true);
    expect(classifyProviderError(undefined, "OpenRouter returned reasoning but no content").errorClass).toBe("H_unknown");
  });
});

describe("shared pool semaphore", () => {
  it("allows three interactive leases and refuses the fourth", async () => {
    const { env } = poolEnv();
    const a = await acquirePoolSlot(env, { runId: "run_1" });
    const b = await acquirePoolSlot(env, { runId: "run_1" });
    const c = await acquirePoolSlot(env, { runId: "run_1" });
    expect(new Set([a.slotNumber, b.slotNumber, c.slotNumber]).size).toBe(3);
    await expect(acquirePoolSlot(env, { runId: "run_1", waits: 0 })).rejects.toMatchObject({ code: "pool_saturated" });
    expect(POOL_LANES.interactive).toBe(3);
  });

  it("keeps a separate background lane of two", async () => {
    const { env } = poolEnv();
    for (let i = 0; i < 3; i++) await acquirePoolSlot(env, { runId: "run_1" });
    const b1 = await acquirePoolSlot(env, { runId: "run_1", lane: "background" });
    const b2 = await acquirePoolSlot(env, { runId: "run_1", lane: "background" });
    expect([b1.lane, b2.lane]).toEqual(["background", "background"]);
    await expect(acquirePoolSlot(env, { runId: "run_1", lane: "background", waits: 0 })).rejects.toMatchObject({
      code: "pool_saturated",
    });
  });

  it("releases by lease id, so a stale lease cannot free a slot that now belongs to another call", async () => {
    const { env } = poolEnv();
    const first = await acquirePoolSlot(env, { runId: "run_1" });
    // A release with the wrong lease is a no-op.
    await releasePoolSlot(env, { ...first, leaseId: "lease_someone_else" });
    expect((await poolUsage(env, "interactive")).leased).toBe(1);
    await releasePoolSlot(env, first);
    expect((await poolUsage(env, "interactive")).leased).toBe(0);
  });

  it("takes over a slot whose lease has expired", async () => {
    const { env } = poolEnv();
    const stale = await acquirePoolSlot(env, { runId: "run_1", holdMs: -1000 });
    const fresh = await acquirePoolSlot(env, { runId: "run_2", waits: 0 });
    expect(fresh.slotNumber).toBe(stale.slotNumber);
    expect(LEASE_MS).toBe(180_000);
  });

  it("routes background agents to the background lane", () => {
    expect(laneFor("chief_planner", "planner")).toBe("background");
    expect(laneFor("reviewer", "review")).toBe("background");
    expect(laneFor("graphic_analyst", "visual")).toBe("interactive");
  });
});
