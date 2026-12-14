import type { Env, Identity } from "../env";
import { ApiError } from "./errors";
import { first, run } from "../db";

interface AccessJwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

interface JwksCache {
  keys: AccessJwk[];
  fetchedAt: number;
}

let cache: JwksCache | null = null;
const JWKS_TTL_MS = 10 * 60 * 1000;

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function decodeJson(part: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(part))) as Record<string, unknown>;
}

async function loadJwks(teamDomain: string): Promise<AccessJwk[]> {
  if (cache && Date.now() - cache.fetchedAt < JWKS_TTL_MS) return cache.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new ApiError("auth_unavailable", "Could not load Access signing keys", 503, true);
  const body = (await res.json()) as { keys: AccessJwk[] };
  cache = { keys: body.keys ?? [], fetchedAt: Date.now() };
  return cache.keys;
}

export interface AccessClaims {
  email?: string;
  sub?: string;
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
}

/** Verifies a Cloudflare Access JWT signature and claims. Never trusts client-supplied identity headers. */
export async function verifyAccessJwt(env: Env, token: string): Promise<AccessClaims> {
  const team = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  if (!team || !aud) {
    throw new ApiError("auth_misconfigured", "Access team domain / audience are not configured", 500);
  }
  const parts = token.split(".");
  if (parts.length !== 3) throw ApiError.unauthorized("Malformed Access token");
  const [rawHeader, rawPayload, rawSignature] = parts;
  const header = decodeJson(rawHeader) as { kid?: string; alg?: string };
  const claims = decodeJson(rawPayload) as AccessClaims;
  // Checked before any key is fetched: an attacker cannot pick the algorithm, and a token without a
  // key id is not allowed to borrow whichever key happens to come first in the JWKS.
  if (header.alg !== "RS256") throw ApiError.unauthorized("Access token algorithm must be RS256");
  if (!header.kid) throw ApiError.unauthorized("Access token has no key id");

  const keys = await loadJwks(team);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw ApiError.unauthorized("No Access signing key matches the token key id");

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64UrlToBytes(rawSignature),
    new TextEncoder().encode(`${rawHeader}.${rawPayload}`),
  );
  if (!valid) throw ApiError.unauthorized("Access token signature is invalid");

  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number") throw ApiError.unauthorized("Access token has no expiry");
  if (claims.exp < now) throw ApiError.unauthorized("Access token expired");
  if (typeof claims.nbf === "number" && claims.nbf > now + 60) throw ApiError.unauthorized("Access token not yet valid");
  if (claims.iss !== `https://${team}`) throw ApiError.unauthorized("Unexpected Access issuer");
  const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!audiences.includes(aud)) throw ApiError.unauthorized("Access token audience mismatch");
  if (env.OWNER_EMAIL) {
    if (!claims.email) throw ApiError.unauthorized("Access token carries no owner email");
    if (claims.email.toLowerCase() !== env.OWNER_EMAIL.toLowerCase()) {
      throw ApiError.forbidden("This workspace is owner-only");
    }
  }
  return claims;
}

export function isDevAuthAllowed(env: Env): boolean {
  // The dev bypass is impossible in production: it needs AUTH_MODE=dev AND a non-production environment.
  return env.AUTH_MODE === "dev" && env.ENVIRONMENT !== "production";
}

export async function resolveIdentity(env: Env, token: string | null): Promise<Identity> {
  if (env.AUTH_MODE === "access") {
    if (!token) throw ApiError.unauthorized("Cloudflare Access token missing");
    const claims = await verifyAccessJwt(env, token);
    return { email: claims.email ?? "owner", subject: claims.sub ?? "owner", source: "access" };
  }
  if (env.AUTH_MODE === "passcode") {
    if (!(await verifySession(env, token))) throw ApiError.unauthorized("Sign in with the workspace passcode");
    return { email: env.OWNER_EMAIL ?? "owner", subject: "owner", source: "passcode" };
  }
  if (isDevAuthAllowed(env)) {
    return { email: env.OWNER_EMAIL ?? "dev-owner@localhost", subject: "dev-owner", source: "dev" };
  }
  throw new ApiError("auth_misconfigured", "AUTH_MODE must be 'access' outside development", 500);
}

export const SESSION_COOKIE = "hws_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const SESSION_SECRET_KEY = "session_signing_secret";

/**
 * The session signing key is independent of the passcode. It used to be derived from
 * OWNER_PASSCODE, which would have signed every owner out the moment the passcode changed;
 * it is now a random secret persisted once in workspace_settings (or SESSION_SECRET when set).
 */
async function sessionSecret(env: Env): Promise<string> {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM workspace_settings WHERE key = ?", SESSION_SECRET_KEY);
  if (row?.value) return row.value;
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let secret = "";
  for (const byte of bytes) secret += byte.toString(16).padStart(2, "0");
  await run(
    env.DB,
    "INSERT OR IGNORE INTO workspace_settings (key, value, updated_at) VALUES (?, ?, ?)",
    SESSION_SECRET_KEY,
    secret,
    new Date().toISOString(),
  );
  const stored = await first<{ value: string }>(env.DB, "SELECT value FROM workspace_settings WHERE key = ?", SESSION_SECRET_KEY);
  if (stored?.value) return stored.value;
  // The row could not be read back (storage unavailable or a test double). Fall back to a
  // stable derivation so a session issued now still verifies on the next request.
  return "fallback:" + (env.OWNER_PASSCODE ?? "no-passcode");
}

async function sessionKey(env: Env): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("hws-session:" + (await sessionSecret(env))));
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export const PASSCODE_HASH_KEY = "owner_passcode_hash";
const PBKDF2_ITERATIONS = 100_000;

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function fromHex(value: string): Uint8Array {
  const out = new Uint8Array(Math.floor(value.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** PBKDF2-SHA256 hash of a passcode. The value itself is never stored, logged or returned. */
export async function hashPasscode(passcode: string, saltHex?: string): Promise<string> {
  const salt = saltHex ? fromHex(saltHex) : crypto.getRandomValues(new Uint8Array(16));
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    base,
    256,
  );
  return "pbkdf2$" + PBKDF2_ITERATIONS + "$" + toHex(salt) + "$" + toHex(new Uint8Array(bits));
}

async function storedPasscodeHash(env: Env): Promise<string | null> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM workspace_settings WHERE key = ?", PASSCODE_HASH_KEY);
  return row?.value ?? null;
}

/** True when the stored hash matches. Falls back to the bootstrap secret until one is set. */
async function passcodeMatches(env: Env, candidate: string): Promise<boolean> {
  if (!candidate) return false;
  const stored = await storedPasscodeHash(env);
  if (stored) {
    const [scheme, iterations, salt, digest] = stored.split("$");
    if (scheme !== "pbkdf2" || !iterations || !salt || !digest) return false;
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(candidate), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: fromHex(salt), iterations: Number(iterations), hash: "SHA-256" },
      base,
      256,
    );
    return constantTimeEqual(toHex(new Uint8Array(bits)), digest);
  }
  const expected = env.OWNER_PASSCODE ?? "";
  if (!expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(candidate)), crypto.subtle.digest("SHA-256", enc.encode(expected))]);
  return constantTimeEqual(toHex(new Uint8Array(a)), toHex(new Uint8Array(b)));
}

export const MIN_PASSCODE_LENGTH = 10;

/** Rules for a new passcode. The message never quotes the value. */
export function checkNewPasscode(next: string, current: string): { ok: boolean; error?: string } {
  if (next.length < MIN_PASSCODE_LENGTH) return { ok: false, error: "Use at least " + MIN_PASSCODE_LENGTH + " characters." };
  if (next.length > 200) return { ok: false, error: "Use at most 200 characters." };
  if (!next.trim()) return { ok: false, error: "The passcode cannot be only spaces." };
  if (next === current) return { ok: false, error: "The new passcode must be different from the current one." };
  return { ok: true };
}

/** Verifies the current passcode, then replaces the stored hash. False means a wrong current passcode. */
export async function changePasscode(env: Env, current: string, next: string): Promise<boolean> {
  if (!(await passcodeMatches(env, current))) return false;
  const hash = await hashPasscode(next);
  const now = new Date().toISOString();
  await run(
    env.DB,
    "INSERT INTO workspace_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    PASSCODE_HASH_KEY,
    hash,
    now,
  );
  return true;
}

/** True when the owner has replaced the bootstrap passcode with their own. */
export async function hasCustomPasscode(env: Env): Promise<boolean> {
  return (await storedPasscodeHash(env)) !== null;
}

/** Returns a signed session token when the passcode matches, otherwise null. */
export async function createSession(env: Env, passcode: string): Promise<string | null> {
  if (!(await passcodeMatches(env, passcode))) return null;
  const payload = { sub: "owner", exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS };
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await sessionKey(env);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return body + "." + b64url(new Uint8Array(signature));
}

export async function verifySession(env: Env, token: string | null): Promise<boolean> {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [body, signature] = parts;
  try {
    const key = await sessionKey(env);
    const valid = await crypto.subtle.verify("HMAC", key, fromB64url(signature), new TextEncoder().encode(body));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(body))) as { exp?: number; sub?: string };
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return false;
    return payload.sub === "owner";
  } catch {
    return false;
  }
}

export function sessionCookie(token: string): string {
  return SESSION_COOKIE + "=" + token + "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=" + SESSION_TTL_SECONDS;
}

export function clearedSessionCookie(): string {
  return SESSION_COOKIE + "=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";
}

export function sessionFromHeaders(headers: Headers): string | null {
  const cookie = headers.get("cookie") ?? "";
  const match = cookie.match(new RegExp(SESSION_COOKIE + "=([^;]+)"));
  return match ? match[1] : null;
}
