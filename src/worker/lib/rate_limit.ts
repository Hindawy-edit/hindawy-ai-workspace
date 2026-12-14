import type { Env } from "../env";
import { first, run } from "../db";
import { nowIso } from "./ids";

/** Ten failed passcode attempts in fifteen minutes is far more than an owner mistyping. */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 10;

export interface LoginLimit {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface AttemptRow {
  failures: number;
  window_start: string;
}

/** The attempt key: the calling address, hashed so the table never stores a raw IP. */
export async function loginKey(request: Request): Promise<string> {
  const forwarded = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "";
  const address = forwarded.split(",")[0].trim() || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 32);
}

function windowExpired(windowStart: string, now: number): boolean {
  const started = Date.parse(windowStart);
  return !Number.isFinite(started) || now - started >= LOGIN_WINDOW_MS;
}

/**
 * Counts failures per address in a fixed window. A stored counter, not an in-memory one: a Worker
 * isolate is thrown away constantly, so anything held in memory would reset the limit at will.
 */
export async function checkLoginLimit(env: Env, key: string, now = Date.now()): Promise<LoginLimit> {
  const row = await first<AttemptRow>(
    env.DB,
    "SELECT failures, window_start FROM login_attempts WHERE key = ?",
    key,
  );
  if (!row || windowExpired(String(row.window_start), now)) {
    return { allowed: true, remaining: LOGIN_MAX_FAILURES, retryAfterSeconds: 0 };
  }
  const failures = Number(row.failures ?? 0);
  const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(String(row.window_start)) + LOGIN_WINDOW_MS - now) / 1000));
  if (failures >= LOGIN_MAX_FAILURES) return { allowed: false, remaining: 0, retryAfterSeconds };
  return { allowed: true, remaining: LOGIN_MAX_FAILURES - failures, retryAfterSeconds };
}

export async function recordLoginFailure(env: Env, key: string, now = Date.now()): Promise<void> {
  const row = await first<AttemptRow>(env.DB, "SELECT failures, window_start FROM login_attempts WHERE key = ?", key);
  const expired = !row || windowExpired(String(row.window_start), now);
  const failures = expired ? 1 : Number(row.failures ?? 0) + 1;
  const windowStart = expired ? new Date(now).toISOString() : String(row.window_start);
  await run(
    env.DB,
    "INSERT INTO login_attempts (key, failures, window_start, last_failure_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET failures = excluded.failures, window_start = excluded.window_start, last_failure_at = excluded.last_failure_at",
    key,
    failures,
    windowStart,
    nowIso(),
  );
}

export async function clearLoginFailures(env: Env, key: string): Promise<void> {
  await run(env.DB, "DELETE FROM login_attempts WHERE key = ?", key);
}
