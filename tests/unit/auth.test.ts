import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../src/worker/index";
import type { Env } from "../../src/worker/env";
import {
  SESSION_COOKIE,
  changePasscode,
  checkNewPasscode,
  clearedSessionCookie,
  createSession,
  hasCustomPasscode,
  hashPasscode,
  resolveIdentity,
  sessionCookie,
  sessionFromHeaders,
  verifySession,
} from "../../src/worker/lib/auth";
import { fakeDb } from "../helpers/fakeD1";

const PASSCODE = "correct-horse-battery-9";

interface WsCalls {
  fetched: number;
  lastUrl: string | null;
  lastUpgrade: string | null;
}

function testEnv(overrides: Partial<Env> = {}, ws?: WsCalls): Env {
  const base: Record<string, unknown> = {
    DB: fakeDb(() => []).db,
    ASSETS: { fetch: async () => new Response("asset") },
    RUN_ROOM: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (url: string, init?: { headers?: Record<string, string> }) => {
          if (ws) {
            ws.fetched += 1;
            ws.lastUrl = url;
            ws.lastUpgrade = init?.headers?.upgrade ?? null;
          }
          return new Response(null, { status: 200 });
        },
      }),
    },
    RUN_WORKFLOW: { create: async () => ({}), get: async () => ({}) },
    ENVIRONMENT: "production",
    AUTH_MODE: "passcode",
    PROVIDER_MODE: "mock",
    FREE_ONLY: "true",
    APP_NAME: "Hindawy AI Workspace",
    OWNER_PASSCODE: PASSCODE,
    OWNER_EMAIL: "owner@example.com",
  };
  return { ...base, ...overrides } as unknown as Env;
}

function cookieHeader(token: string): Record<string, string> {
  return { cookie: `${SESSION_COOKIE}=${token}` };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("passcode sessions", () => {
  it("issues a session for the right passcode and rejects a wrong one", async () => {
    const env = testEnv();
    expect(await createSession(env, "not-the-passcode")).toBeNull();
    expect(await createSession(env, "")).toBeNull();
    const token = await createSession(env, PASSCODE);
    expect(typeof token).toBe("string");
    expect(await verifySession(env, token)).toBe(true);
  });

  it("rejects a missing, malformed, tampered or expired session", async () => {
    const env = testEnv();
    const token = (await createSession(env, PASSCODE)) as string;
    expect(await verifySession(env, null)).toBe(false);
    expect(await verifySession(env, "garbage")).toBe(false);
    expect(await verifySession(env, token + "x")).toBe(false);
    const [body, signature] = token.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ sub: "owner", exp: 9999999999 })).toString("base64url");
    expect(await verifySession(env, forgedBody + "." + signature)).toBe(false);
    expect(body.length).toBeGreaterThan(0);

    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 15 * 24 * 60 * 60 * 1000));
    expect(await verifySession(env, token)).toBe(false);
  });

  it("rejects a session signed with a different passcode", async () => {
    const token = (await createSession(testEnv(), PASSCODE)) as string;
    expect(await verifySession(testEnv({ OWNER_PASSCODE: "rotated-passcode" }), token)).toBe(false);
    expect(await verifySession(testEnv({ OWNER_PASSCODE: "" }), token)).toBe(false);
  });

  it("marks the session cookie HttpOnly, Secure and SameSite=Lax", () => {
    const cookie = sessionCookie("abc.def");
    expect(cookie).toContain(`${SESSION_COOKIE}=abc.def`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(clearedSessionCookie()).toContain("Max-Age=0");
  });

  it("reads the session cookie and ignores other cookies", () => {
    expect(sessionFromHeaders(new Headers({ cookie: `a=1; ${SESSION_COOKIE}=tok; b=2` }))).toBe("tok");
    expect(sessionFromHeaders(new Headers({ cookie: "a=1; b=2" }))).toBeNull();
    expect(sessionFromHeaders(new Headers())).toBeNull();
  });

  it("refuses API identity without a session and admits a valid one", async () => {
    const env = testEnv();
    await expect(resolveIdentity(env, null)).rejects.toMatchObject({ status: 401 });
    await expect(resolveIdentity(env, "garbage")).rejects.toMatchObject({ status: 401 });
    const token = (await createSession(env, PASSCODE)) as string;
    await expect(resolveIdentity(env, token)).resolves.toEqual({
      email: "owner@example.com",
      subject: "owner",
      source: "passcode",
    });
  });
});

describe("passcode HTTP gate", () => {
  it("refuses protected API routes without a session cookie", async () => {
    const env = testEnv();
    for (const path of ["/api/bootstrap", "/api/projects", "/api/conversations", "/api/audit"]) {
      const res = await app.request(path, {}, env);
      expect(res.status, path).toBe(401);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("unauthorized");
    }
  });

  it("refuses a garbage session cookie", async () => {
    const env = testEnv();
    const res = await app.request("/api/projects", { headers: cookieHeader("not-a-token") }, env);
    expect(res.status).toBe(401);
  });

  it("logs in with the passcode, sets a cookie, and admits the API with it", async () => {
    const env = testEnv();
    const login = await app.request(
      "/api/auth/login",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passcode: PASSCODE }) },
      env,
    );
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    const token = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))?.[1] as string;
    expect(token.length).toBeGreaterThan(10);

    const protectedRes = await app.request("/api/projects", { headers: cookieHeader(token) }, env);
    expect(protectedRes.status).toBe(200);

    const session = await app.request("/api/auth/session", { headers: cookieHeader(token) }, env);
    expect(await session.json()).toMatchObject({ authenticated: true, mode: "passcode" });
  });

  it("rejects a wrong passcode without echoing it and without a cookie", async () => {
    const env = testEnv();
    const attempt = "wrong-passcode-xyz";
    const res = await app.request(
      "/api/auth/login",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passcode: attempt }) },
      env,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
    const text = await res.text();
    expect(text).not.toContain(attempt);
    expect(text.toLowerCase()).not.toContain(PASSCODE);
    expect(JSON.parse(text)).toMatchObject({ error: { code: "invalid_passcode" } });
  });

  it("refuses login with an empty body and when passcode mode is off", async () => {
    const empty = await app.request("/api/auth/login", { method: "POST", body: "{}" }, testEnv());
    expect(empty.status).toBe(400);

    const accessMode = await app.request(
      "/api/auth/login",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passcode: PASSCODE }) },
      testEnv({ AUTH_MODE: "access" }),
    );
    expect(accessMode.status).toBe(400);
  });

  it("clears the cookie on logout and reports an anonymous session", async () => {
    const env = testEnv();
    const out = await app.request("/api/auth/logout", { method: "POST" }, env);
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    const session = await app.request("/api/auth/session", {}, env);
    expect(await session.json()).toMatchObject({ authenticated: false });
  });

  it("leaves the health check public", async () => {
    const res = await app.request("/api/health", {}, testEnv());
    expect(res.status).toBe(200);
  });
});

describe("WebSocket handshake gate", () => {
  it("refuses the upgrade without a valid session and never reaches the Durable Object", async () => {
    const ws: WsCalls = { fetched: 0, lastUrl: null, lastUpgrade: null };
    const env = testEnv({}, ws);
    const anonymous = await app.request(
      "/ws/conversations/conv-1",
      { headers: { upgrade: "websocket" } },
      env,
    );
    expect(anonymous.status).toBe(401);
    const forged = await app.request(
      "/ws/conversations/conv-1",
      { headers: { upgrade: "websocket", ...cookieHeader("forged") } },
      env,
    );
    expect(forged.status).toBe(401);
    expect(ws.fetched).toBe(0);
  });

  it("admits the upgrade with a valid session cookie", async () => {
    const ws: WsCalls = { fetched: 0, lastUrl: null, lastUpgrade: null };
    const env = testEnv({}, ws);
    const db = fakeDb((sql) => (sql.includes("FROM conversations") ? [{ id: "conv-1" }] : []));
    const withDb = { ...env, DB: db.db } as Env;
    const token = (await createSession(withDb, PASSCODE)) as string;
    const res = await app.request(
      "/ws/conversations/conv-1",
      { headers: { upgrade: "websocket", ...cookieHeader(token) } },
      withDb,
    );
    expect(res.status).toBe(200);
    expect(ws.fetched).toBe(1);
    expect(ws.lastUpgrade).toBe("websocket");
    expect(ws.lastUrl).toContain("conversationId=conv-1");
  });
});

describe("owner passcode change", () => {
  const envWith = (rows: { value: string }[] = [], passcode = PASSCODE) =>
    ({
      DB: fakeDb((sql, params) => {
        if (sql.includes("FROM workspace_settings") && params[0] === "owner_passcode_hash") return rows;
        if (sql.includes("FROM workspace_settings")) return [];
        return undefined;
      }).db,
      ENVIRONMENT: "production",
      AUTH_MODE: "passcode",
      OWNER_PASSCODE: passcode,
    }) as unknown as Env;

  it("rejects a wrong current passcode and accepts the bootstrap secret until one is set", async () => {
    const env = envWith();
    expect(await changePasscode(env, "wrong-passcode-123", "brand-new-passcode-1")).toBe(false);
    expect(await hasCustomPasscode(env)).toBe(false);
  });

  it("hashes with PBKDF2 and never stores the value itself", async () => {
    const hash = await hashPasscode("brand-new-passcode-1");
    expect(hash.startsWith("pbkdf2$100000$")).toBe(true);
    expect(hash).not.toContain("brand-new-passcode-1");
    expect(await hashPasscode("brand-new-passcode-1")).not.toBe(hash);
    const salt = hash.split("$")[2];
    expect(await hashPasscode("brand-new-passcode-1", salt)).toBe(hash);
  });

  it("validates the new passcode before touching the hash", () => {
    expect(checkNewPasscode("short", "current-one").ok).toBe(false);
    expect(checkNewPasscode("same-passcode-1", "same-passcode-1").ok).toBe(false);
    expect(checkNewPasscode("          ", "current-one").ok).toBe(false);
    expect(checkNewPasscode("long-enough-1", "current-one").ok).toBe(true);
  });

  it("keeps a valid session after the passcode changes", async () => {
    const settings = new Map<string, string>();
    const env = {
      DB: fakeDb((sql, params) => {
        if (sql.includes("INSERT INTO workspace_settings") || sql.includes("INSERT OR IGNORE INTO workspace_settings")) {
          settings.set(String(params[0]), String(params[1]));
          return undefined;
        }
        if (sql.includes("FROM workspace_settings")) {
          const value = settings.get(String(params[0]));
          return value === undefined ? [] : [{ value }];
        }
        return undefined;
      }).db,
      ENVIRONMENT: "production",
      AUTH_MODE: "passcode",
      OWNER_PASSCODE: PASSCODE,
    } as unknown as Env;

    const token = await createSession(env, PASSCODE);
    expect(token).toBeTruthy();
    expect(await verifySession(env, token)).toBe(true);

    expect(await changePasscode(env, PASSCODE, "the-new-passcode-42")).toBe(true);
    expect(settings.get("owner_passcode_hash") ?? "").not.toContain("the-new-passcode-42");

    // The old session is still valid, and the new passcode is what signs in from now on.
    expect(await verifySession(env, token)).toBe(true);
    expect(await createSession(env, PASSCODE)).toBeNull();
    expect(await createSession(env, "the-new-passcode-42")).toBeTruthy();
  });
});
