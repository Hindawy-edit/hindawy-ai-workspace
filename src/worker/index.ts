import { Hono } from "hono";
import type { AppEnv } from "./env";
import { ApiError, onError } from "./lib/errors";
import { resolveIdentity, sessionFromHeaders } from "./lib/auth";
import { authRoutes } from "./routes/auth";
import { projectRoutes } from "./routes/projects";
import { runRoutes } from "./routes/runs";
import { agentRoutes } from "./routes/agents";
import { libraryRoutes } from "./routes/library";
import { teamRoutes } from "./routes/team";
import { benchmarkRoutes } from "./routes/benchmarks";
import { audit } from "./events";

export { RunRoom } from "./durable/runRoom";
export { RunWorkflow } from "./workflows/run";

const app = new Hono<AppEnv>();

function tokenFromRequest(headers: Headers): string | null {
  const header = headers.get("cf-access-jwt-assertion");
  if (header) return header;
  const cookie = headers.get("cookie") ?? "";
  const match = cookie.match(/CF_Authorization=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  // A cached index.html keeps pointing at asset hashes a later deploy removed, which leaves the
  // SPA unable to boot. HTML is always revalidated; hashed assets stay cacheable.
  if ((headers.get("content-type") ?? "").includes("text/html")) {
    headers.set("cache-control", "no-cache, must-revalidate");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

app.use("*", async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set("requestId", requestId);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) c.header(key, value);
  await next();
  c.header("x-request-id", requestId);
});

const PUBLIC_API_PATHS = new Set(["/api/health", "/api/auth/login", "/api/auth/logout", "/api/auth/session"]);

/**
 * Same-origin check with real URL parsing. A suffix comparison let `evil-app.example.com` pass
 * for a host of `app.example.com`, so the host and the port must match exactly.
 */
export function originMatchesHost(origin: string, host: string | undefined): boolean {
  if (!host) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return parsed.host === host;
}

app.use("/api/*", async (c, next) => {
  const origin = c.req.header("origin");
  const host = c.req.header("host");
  if (origin && !originMatchesHost(origin, host)) {
    throw ApiError.forbidden("Cross-origin request refused");
  }
  if (!PUBLIC_API_PATHS.has(c.req.path)) {
    const token = tokenFromRequest(c.req.raw.headers) ?? sessionFromHeaders(c.req.raw.headers);
    const identity = await resolveIdentity(c.env, token);
    c.set("identity", identity);
  }
  await next();
});

app.get("/api/health", (c) =>
  c.json({
    status: "ok",
    app: c.env.APP_NAME,
    environment: c.env.ENVIRONMENT,
    provider_mode: c.env.PROVIDER_MODE ?? "mock",
    time: new Date().toISOString(),
  }),
);

app.route("/api", authRoutes);
app.route("/api", projectRoutes);
app.route("/api", runRoutes);
app.route("/api", agentRoutes);
app.route("/api", libraryRoutes);
app.route("/api", teamRoutes);
app.route("/api", benchmarkRoutes);

app.all("/api/*", (c) =>
  c.json({ error: { code: "not_found", message: "Unknown API route", request_id: c.get("requestId"), retriable: false } }, 404),
);

// WebSocket upgrade goes straight to the conversation Durable Object.
app.get("/ws/conversations/:id", async (c) => {
  const identity = await resolveIdentity(
    c.env,
    tokenFromRequest(c.req.raw.headers) ?? sessionFromHeaders(c.req.raw.headers),
  );
  const conversationId = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT id FROM conversations WHERE id = ? AND deleted_at IS NULL")
    .bind(conversationId)
    .first();
  if (!row) throw ApiError.notFound("Conversation");
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
    throw new ApiError("upgrade_required", "This endpoint requires a WebSocket upgrade", 426);
  }
  await audit(c.env, "ws.connected", identity.email, conversationId);
  const stub = c.env.RUN_ROOM.get(c.env.RUN_ROOM.idFromName(conversationId));
  const url = new URL("https://run-room.internal/connect");
  url.searchParams.set("conversationId", conversationId);
  return stub.fetch(url.toString(), { headers: { upgrade: "websocket" } });
});

app.notFound(async (c) => {
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  return withSecurityHeaders(asset);
});
app.onError(onError);

export default app;
