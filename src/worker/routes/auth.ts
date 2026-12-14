import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "../lib/errors";
import {
  changePasscode,
  checkNewPasscode,
  clearedSessionCookie,
  createSession,
  hasCustomPasscode,
  sessionCookie,
  sessionFromHeaders,
  verifySession,
} from "../lib/auth";
import { audit } from "../events";
import { checkLoginLimit, clearLoginFailures, loginKey, recordLoginFailure } from "../lib/rate_limit";

export const authRoutes = new Hono<AppEnv>();

/**
 * Owner passcode sign-in. The passcode arrives in the request body, is compared against the
 * OWNER_PASSCODE secret, and is never echoed back, never written to the audit log and never
 * included in an error message.
 */
authRoutes.post("/auth/login", async (c) => {
  if (c.env.AUTH_MODE !== "passcode") {
    throw new ApiError("auth_mode_unavailable", "Passcode sign-in is not enabled on this deployment", 400);
  }
  const body = (await c.req.json().catch(() => ({}))) as { passcode?: unknown };
  const passcode = typeof body.passcode === "string" ? body.passcode : "";
  const attemptKey = await loginKey(c.req.raw);
  const limit = await checkLoginLimit(c.env, attemptKey);
  if (!limit.allowed) {
    c.header("retry-after", String(limit.retryAfterSeconds));
    await audit(c.env, "auth.login_blocked", "anonymous", attemptKey, {
      retry_after_seconds: limit.retryAfterSeconds,
    });
    throw new ApiError(
      "login_rate_limited",
      "Too many failed sign-in attempts. Try again in " + Math.ceil(limit.retryAfterSeconds / 60) + " minutes.",
      429,
    );
  }
  if (!passcode) throw new ApiError("passcode_required", "Enter the workspace passcode", 400);
  const token = await createSession(c.env, passcode);
  if (!token) {
    await recordLoginFailure(c.env, attemptKey);
    // Deliberately generic: no hint about length or closeness, and no echo of the attempt.
    throw new ApiError("invalid_passcode", "That passcode is not correct", 401);
  }
  await clearLoginFailures(c.env, attemptKey);
  c.header("set-cookie", sessionCookie(token));
  return c.json({ authenticated: true });
});

authRoutes.post("/auth/logout", (c) => {
  c.header("set-cookie", clearedSessionCookie());
  return c.json({ authenticated: false });
});

authRoutes.get("/auth/session", async (c) => {
  const authenticated = c.env.AUTH_MODE === "passcode" ? await verifySession(c.env, sessionFromHeaders(c.req.raw.headers)) : false;
  return c.json({ authenticated, mode: c.env.AUTH_MODE ?? "dev" });
});

/**
 * Owner passcode change. The current passcode is verified against the stored PBKDF2 hash, the
 * new one is validated and hashed, and neither value is ever echoed, logged or audited.
 */
authRoutes.post("/auth/passcode", async (c) => {
  if (c.env.AUTH_MODE !== "passcode") {
    throw new ApiError("auth_mode_unavailable", "Passcode sign-in is not enabled on this deployment", 400);
  }
  const identity = c.get("identity");
  const body = (await c.req.json().catch(() => ({}))) as { current?: unknown; next?: unknown };
  const current = typeof body.current === "string" ? body.current : "";
  const next = typeof body.next === "string" ? body.next : "";
  if (!current) throw new ApiError("current_passcode_required", "Enter your current passcode", 400);
  const check = checkNewPasscode(next, current);
  if (!check.ok) throw new ApiError("weak_passcode", check.error ?? "Choose a stronger passcode", 400);
  const changed = await changePasscode(c.env, current, next);
  if (!changed) {
    // One clear error, no lockout: the session already proves who is asking.
    throw new ApiError("invalid_passcode", "That current passcode is not correct", 401);
  }
  await audit(c.env, "passcode.changed", identity.email, "owner");
  return c.json({ changed: true, session_kept: true });
});

authRoutes.get("/auth/passcode", async (c) => {
  return c.json({ custom: await hasCustomPasscode(c.env), min_length: 10 });
});
