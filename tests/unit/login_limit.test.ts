import { describe, expect, it } from "vitest";
import app from "../../src/worker/index";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  checkLoginLimit,
  clearLoginFailures,
  loginKey,
  recordLoginFailure,
} from "../../src/worker/lib/rate_limit";

function attemptStore() {
  const rows = new Map<string, { failures: number; window_start: string; last_failure_at: string }>();
  const fake = fakeDb((sql, params) => {
    if (sql.startsWith("SELECT failures")) {
      const row = rows.get(String(params[0]));
      return row ? [{ ...row }] : [];
    }
    if (sql.startsWith("INSERT INTO login_attempts")) {
      rows.set(String(params[0]), {
        failures: Number(params[1]),
        window_start: String(params[2]),
        last_failure_at: String(params[3]),
      });
      return undefined;
    }
    if (sql.startsWith("DELETE FROM login_attempts")) {
      rows.delete(String(params[0]));
      return undefined;
    }
    return [];
  });
  return { rows, db: fake.db };
}

function envWith(db: D1Database): Env {
  return {
    DB: db,
    ASSETS: { fetch: async () => new Response("asset") },
    ENVIRONMENT: "production",
    AUTH_MODE: "passcode",
    PROVIDER_MODE: "mock",
    APP_NAME: "Hindawy AI Workspace",
    OWNER_PASSCODE: "correct-horse-battery-9",
    OWNER_EMAIL: "owner@example.com",
  } as unknown as Env;
}

describe("login rate limiting", () => {
  it("hashes the caller address instead of storing it", async () => {
    const key = await loginKey(new Request("https://app.example.com/api/auth/login", { headers: { "cf-connecting-ip": "203.0.113.9" } }));
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toContain("203.0.113.9");
    const other = await loginKey(new Request("https://app.example.com/api/auth/login", { headers: { "cf-connecting-ip": "198.51.100.4" } }));
    expect(other).not.toBe(key);
  });

  it("allows the first failures and blocks once the limit is reached", async () => {
    const { db } = attemptStore();
    const env = envWith(db);
    const key = "k1";
    expect((await checkLoginLimit(env, key)).allowed).toBe(true);
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) await recordLoginFailure(env, key);
    expect((await checkLoginLimit(env, key)).allowed).toBe(true);
    await recordLoginFailure(env, key);
    const blocked = await checkLoginLimit(env, key);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(LOGIN_WINDOW_MS / 1000);
  });

  it("forgets failures once the window has passed", async () => {
    const { db } = attemptStore();
    const env = envWith(db);
    const key = "k2";
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure(env, key);
    expect((await checkLoginLimit(env, key)).allowed).toBe(false);
    const later = Date.now() + LOGIN_WINDOW_MS + 1000;
    expect((await checkLoginLimit(env, key, later)).allowed).toBe(true);
    await recordLoginFailure(env, key, later);
    const row = await checkLoginLimit(env, key, later);
    expect(row.allowed).toBe(true);
    expect(row.remaining).toBe(LOGIN_MAX_FAILURES - 1);
  });

  it("clears the counter after a successful sign-in", async () => {
    const { db } = attemptStore();
    const env = envWith(db);
    await recordLoginFailure(env, "k3");
    await clearLoginFailures(env, "k3");
    expect((await checkLoginLimit(env, "k3")).remaining).toBe(LOGIN_MAX_FAILURES);
  });

  it("answers 429 with a retry-after header once the address is blocked", async () => {
    const { db } = attemptStore();
    const env = envWith(db);
    const request = (): Request =>
      new Request("https://app.example.com/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", host: "app.example.com" },
        body: JSON.stringify({ passcode: "wrong" }),
      });
    const key = await loginKey(request());
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure(env, key);
    const res = await app.request(request(), undefined, env);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("login_rate_limited");
    expect(body.error.message).not.toContain("wrong");
  });

  it("still returns the generic message for a wrong passcode before the limit", async () => {
    const { db } = attemptStore();
    const env = envWith(db);
    const res = await app.request(
      new Request("https://app.example.com/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", host: "app.example.com" },
        body: JSON.stringify({ passcode: "wrong" }),
      }),
      undefined,
      env,
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("invalid_passcode");
  });
});
