import { describe, expect, it } from "vitest";
import { assertZeroSpendRoute, guardVerdict } from "../../src/worker/routing/guard";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

function envWith(row: Record<string, unknown> | null, vars: Record<string, string> = {}) {
  const { db, calls } = fakeDb((sql) => (sql.includes("FROM model_endpoints") ? (row ? [row] : []) : undefined));
  return { env: { DB: db, FREE_ONLY: "true", PROVIDER_MODE: "live", ...vars } as unknown as Env, calls };
}

describe("zero-spend guard at the final boundary (3.6)", () => {
  it("rejects a paid endpoint", () => {
    expect(guardVerdict({ billing_status: "paid_locked", status: "qualified", enabled: 1 }).allowed).toBe(false);
  });

  it("rejects a trial-only endpoint", () => {
    expect(guardVerdict({ billing_status: "free_trial", status: "qualified", enabled: 1 }).allowed).toBe(false);
  });

  it("rejects an unknown billing class", () => {
    expect(guardVerdict({ billing_status: "", status: "qualified", enabled: 1 }).allowed).toBe(false);
    expect(guardVerdict({ billing_status: "unverified", status: "qualified", enabled: 1 }).allowed).toBe(false);
  });

  it("rejects a disabled endpoint", () => {
    expect(guardVerdict({ billing_status: "free_active", status: "free_active", enabled: 0 }).allowed).toBe(false);
  });

  it("rejects a route with no registry row, because its cost class cannot be trusted", () => {
    expect(guardVerdict(null).allowed).toBe(false);
  });

  it("allows a free, enabled endpoint", () => {
    expect(guardVerdict({ billing_status: "free_active", status: "free_active", enabled: 1 }).allowed).toBe(true);
    expect(guardVerdict({ billing_status: "free_shared_quota", status: "qualified", enabled: 1 }).allowed).toBe(true);
  });

  it("throws before dispatch for a paid row and makes no other call", async () => {
    const { env, calls } = envWith({ billing_status: "paid_locked", status: "qualified", enabled: 1 });
    await expect(assertZeroSpendRoute(env, { provider: "gemini", model: "m", endpointId: "ep_1" })).rejects.toMatchObject({
      code: "paid_route_blocked",
    });
    expect(calls.every((c) => c.sql.includes("model_endpoints"))).toBe(true);
  });

  it("throws when the registry has no row for the route", async () => {
    const { env } = envWith(null);
    await expect(assertZeroSpendRoute(env, { provider: "gemini", model: "m" })).rejects.toMatchObject({ code: "paid_route_blocked" });
  });

  it("passes a free endpoint through to dispatch", async () => {
    const { env } = envWith({ billing_status: "free_active", status: "free_active", enabled: 1 });
    await expect(assertZeroSpendRoute(env, { provider: "gemini", model: "m", endpointId: "ep_1" })).resolves.toBeUndefined();
  });

  it("refuses to dispatch at all when FREE_ONLY is off", async () => {
    const { env } = envWith({ billing_status: "free_active", status: "free_active", enabled: 1 }, { FREE_ONLY: "false" });
    await expect(assertZeroSpendRoute(env, { provider: "gemini", model: "m" })).rejects.toMatchObject({ code: "paid_route_blocked" });
  });
});
