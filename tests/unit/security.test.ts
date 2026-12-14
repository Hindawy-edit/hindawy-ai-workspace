import { beforeAll, describe, expect, it, vi } from "vitest";
import app, { originMatchesHost } from "../../src/worker/index";
import type { Env } from "../../src/worker/env";
import { verifyAccessJwt } from "../../src/worker/lib/auth";

const TEAM = "hindawy.cloudflareaccess.com";
const AUD = "aud-0123456789";
const OWNER = "owner@example.com";

function b64url(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("originMatchesHost", () => {
  it("accepts the exact same host", () => {
    expect(originMatchesHost("https://app.example.com", "app.example.com")).toBe(true);
  });

  it("refuses a host that merely ends with the real host", () => {
    expect(originMatchesHost("https://evil-app.example.com", "app.example.com")).toBe(false);
  });

  it("refuses a different port", () => {
    expect(originMatchesHost("https://app.example.com:8443", "app.example.com")).toBe(false);
  });

  it("accepts a different scheme on the same host", () => {
    expect(originMatchesHost("http://app.example.com", "app.example.com")).toBe(true);
  });

  it("refuses a malformed origin", () => {
    expect(originMatchesHost("not a url", "app.example.com")).toBe(false);
    expect(originMatchesHost("javascript:alert(1)", "app.example.com")).toBe(false);
  });

  it("refuses when the host header is missing", () => {
    expect(originMatchesHost("https://app.example.com", undefined)).toBe(false);
  });
});

function apiEnv(): Env {
  return {
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), first: async () => null, run: async () => ({}) }) }) },
    ASSETS: { fetch: async () => new Response("asset") },
    ENVIRONMENT: "production",
    AUTH_MODE: "passcode",
    PROVIDER_MODE: "mock",
    APP_NAME: "Hindawy AI Workspace",
  } as unknown as Env;
}

describe("cross-origin gate", () => {
  it("answers the public health check for a same-origin request", async () => {
    const res = await app.request("/api/health", { headers: { origin: "https://app.example.com", host: "app.example.com" } }, apiEnv());
    expect(res.status).toBe(200);
  });

  it("refuses a request from a look-alike origin", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { origin: "https://evil-app.example.com", host: "app.example.com" } },
      apiEnv(),
    );
    expect(res.status).toBe(403);
  });

  it("refuses a malformed origin", async () => {
    const res = await app.request("/api/health", { headers: { origin: "http://[::1", host: "app.example.com" } }, apiEnv());
    expect(res.status).toBe(403);
  });
});

interface Keys {
  privateKey: CryptoKey;
  jwk: Record<string, unknown>;
}

let keys: Keys;

async function sign(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "key-1", typ: "JWT" }): Promise<string> {
  const signingInput = b64url(JSON.stringify(header)) + "." + b64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(signingInput));
  return signingInput + "." + b64url(new Uint8Array(signature));
}

function accessEnv(overrides: Partial<Env> = {}): Env {
  return { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER, ...overrides } as unknown as Env;
}

function goodClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    email: OWNER,
    sub: "user-1",
    aud: [AUD],
    iss: `https://${TEAM}`,
    exp: now + 600,
    nbf: now - 10,
    ...overrides,
  };
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  keys = { privateKey: pair.privateKey, jwk: { ...jwk, kid: "key-1", alg: "RS256", use: "sig" } };
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL) => {
      const url = String(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.includes("/cdn-cgi/access/certs")) {
        return new Response(JSON.stringify({ keys: [keys.jwk, { ...keys.jwk, kid: "key-2" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  );
});

describe("Cloudflare Access token validation", () => {
  it("accepts a token signed by the advertised key with every claim present", async () => {
    const claims = await verifyAccessJwt(accessEnv(), await sign(goodClaims()));
    expect(claims.email).toBe(OWNER);
  });

  it("refuses an unsigned token that claims alg none", async () => {
    const token = b64url(JSON.stringify({ alg: "none", typ: "JWT" })) + "." + b64url(JSON.stringify(goodClaims())) + ".";
    await expect(verifyAccessJwt(accessEnv(), token)).rejects.toThrow(/algorithm must be RS256/);
  });

  it("refuses a token with no key id instead of borrowing the first key", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims(), { alg: "RS256" }))).rejects.toThrow(/no key id/);
  });

  it("refuses a token whose key id is not in the key set", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims(), { alg: "RS256", kid: "key-9" }))).rejects.toThrow(
      /No Access signing key matches/,
    );
  });

  it("refuses a token with a broken signature", async () => {
    const token = await sign(goodClaims());
    const parts = token.split(".");
    const tampered = parts[0] + "." + b64url(JSON.stringify(goodClaims({ email: "attacker@example.com" }))) + "." + parts[2];
    await expect(verifyAccessJwt(accessEnv(), tampered)).rejects.toThrow(/signature is invalid/);
  });

  it("refuses an expired token", async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ exp: now - 5 })))).rejects.toThrow(/expired/);
  });

  it("refuses a token with no expiry", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ exp: undefined })))).rejects.toThrow(/no expiry/);
  });

  it("refuses a token that is not valid yet", async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ nbf: now + 600 })))).rejects.toThrow(/not yet valid/);
  });

  it("refuses a token from another issuer, including one with no issuer at all", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ iss: "https://evil.example.com" })))).rejects.toThrow(
      /Unexpected Access issuer/,
    );
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ iss: undefined })))).rejects.toThrow(/Unexpected Access issuer/);
  });

  it("refuses a token minted for another audience", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ aud: ["other-app"] })))).rejects.toThrow(/audience mismatch/);
  });

  it("refuses a token with no email when the workspace is owner-only", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ email: undefined })))).rejects.toThrow(/no owner email/);
  });

  it("refuses a valid token for somebody else", async () => {
    await expect(verifyAccessJwt(accessEnv(), await sign(goodClaims({ email: "someone@example.com" })))).rejects.toThrow(
      /owner-only/,
    );
  });
});
