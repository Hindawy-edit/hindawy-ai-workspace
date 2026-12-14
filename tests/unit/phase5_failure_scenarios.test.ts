import { describe, expect, it } from "vitest";
import {
  requiredModalitiesFor,
  selectEndpoint,
  type EndpointCandidate,
  type EndpointSelectOptions,
} from "../../src/worker/routing/endpoints";
import { classifyRouteFailure } from "../../src/worker/routing/outcomes";
import { assertZeroSpendRoute } from "../../src/worker/routing/guard";
import { releaseStaleReservations, reserveCall } from "../../src/worker/quota";
import { recordAttemptSafely, type RecordAttemptInput } from "../../src/worker/agents/call";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

/**
 * Phase 5.2: deterministic failure scenarios.
 *
 * Every case here is a pure decision or a database double. Nothing reaches a provider, so the suite
 * costs no quota and gives the same answer every run.
 */

function ep(over: Partial<EndpointCandidate> = {}): EndpointCandidate {
  return {
    endpoint_id: "ep_" + (over.provider_model_id ?? "m"),
    canonical_model_id: "canon_" + (over.provider_model_id ?? "m"),
    provider_id: "freemodel",
    provider_model_id: "gpt-6.2-astra",
    protocol: "openai-compatible",
    billing_status: "free_active",
    status: "qualified",
    enabled: 1,
    priority: 10,
    input_modalities: ["text"],
    output_modalities: ["text"],
    ...over,
  };
}

const opts = (over: Partial<EndpointSelectOptions> = {}): EndpointSelectOptions => ({
  production: true,
  required: ["text"],
  ...over,
});

describe("Phase 5.2 provider and model failures", () => {
  it("keeps the provider in play when only the model is gone", () => {
    const verdict = classifyRouteFailure({ status: 404, message: "model not found" });
    expect(verdict.outcome).toBe("model_unavailable");
    expect(verdict.providerWide).toBe(false);

    // The same account still has quota, so its other model answers.
    const selection = selectEndpoint(
      [ep({ provider_model_id: "gone", billing_status: "unavailable", status: "unavailable" }), ep({ provider_model_id: "alive", priority: 20 })],
      opts(),
    );
    expect(selection.status).toBe("selected");
    expect(selection.chosen?.provider_model_id).toBe("alive");
  });

  it("skips the whole FreeModel account when its quota is exhausted", () => {
    const verdict = classifyRouteFailure({ status: 402, message: "insufficient credit" });
    expect(verdict.outcome).toBe("provider_quota_exhausted");
    expect(verdict.providerWide).toBe(true);
    expect(verdict.retriable).toBe(false);

    const selection = selectEndpoint(
      [ep({ provider_model_id: "fm_a", priority: 10 }), ep({ provider_model_id: "fm_b", priority: 11 }), ep({ provider_id: "gemini", provider_model_id: "flash", priority: 30 })],
      opts({ exhausted: ["freemodel"] }),
    );
    expect(selection.chosen?.provider_id).toBe("gemini");
    expect(selection.rejected.map((r) => r.reason)).toContain("account quota exhausted");
  });

  it("moves off an exhausted OpenRouter account to another qualified provider", () => {
    const selection = selectEndpoint(
      [ep({ provider_id: "openrouter", provider_model_id: "nemotron:free", priority: 10 }), ep({ provider_id: "gemini", provider_model_id: "flash-lite", priority: 20 })],
      opts({ exhausted: ["openrouter"] }),
    );
    expect(selection.status).toBe("selected");
    expect(selection.chosen?.provider_id).toBe("gemini");
  });

  it("treats a Gemini rate limit as provider-wide and retriable, not as exhaustion", () => {
    const verdict = classifyRouteFailure({ status: 429, message: "too many requests" });
    expect(verdict.outcome).toBe("provider_rate_limited");
    expect(verdict.providerWide).toBe(true);
    expect(verdict.retriable).toBe(true);
    expect(verdict.outcome).not.toBe("provider_quota_exhausted");
  });

  it("chooses nothing when every free provider is exhausted", () => {
    const selection = selectEndpoint(
      [ep({ provider_id: "freemodel" }), ep({ provider_id: "openrouter" }), ep({ provider_id: "gemini" })],
      opts({ exhausted: ["freemodel", "openrouter", "gemini"] }),
    );
    expect(selection.chosen).toBeNull();
    expect(selection.status).toBe("quota_exhausted");
  });

  it("never returns a paid endpoint as the fallback", () => {
    const selection = selectEndpoint(
      [ep({ provider_id: "freemodel", priority: 10 }), ep({ provider_id: "groq", provider_model_id: "qwen-paid", billing_status: "paid_locked", priority: 20 })],
      opts({ exhausted: ["freemodel"] }),
    );
    expect(selection.chosen).toBeNull();
    expect(selection.status).toBe("quota_exhausted");
    expect(selection.rejected.map((r) => r.reason)).toContain("paid endpoint locked by the zero-spend policy");
  });

  it("refuses an image task when no visual endpoint is qualified", () => {
    expect(requiredModalitiesFor(["text", "image"])).toEqual(["image"]);
    const selection = selectEndpoint([ep({ provider_model_id: "text_only" })], opts({ required: ["image"] }));
    expect(selection.chosen).toBeNull();
    expect(selection.status).toBe("no_capable_endpoint");
    expect(selection.rejected[0].reason).toBe("missing modality image");
  });

  it("blocks a paid route at the final boundary before dispatch", async () => {
    const { db, calls } = fakeDb((sql) =>
      sql.includes("FROM model_endpoints") ? [{ billing_status: "paid_locked", status: "qualified", enabled: 1 }] : undefined,
    );
    const env = { DB: db, FREE_ONLY: "true", PROVIDER_MODE: "live" } as unknown as Env;
    await expect(assertZeroSpendRoute(env, { provider: "groq", model: "paid", endpointId: "ep_paid" })).rejects.toMatchObject({
      code: "paid_route_blocked",
    });
    expect(calls.every((c) => c.sql.includes("model_endpoints"))).toBe(true);
  });
});

describe("Phase 5.2 persistence and reservation safety", () => {
  it("keeps a successful answer when the attempt row cannot be written", async () => {
    const { db } = fakeDb((sql) => {
      if (sql.includes("INSERT INTO provider_attempts")) throw new Error("D1_ERROR: database is locked");
      return undefined;
    });
    const env = { DB: db } as unknown as Env;
    const input: RecordAttemptInput = {
      runId: "run_1",
      taskId: null,
      agentRunId: "ar_1",
      agentId: "agt_1",
      attempt: 1,
      route: { provider: "gemini", model: "flash-lite", endpointId: "ep_1" },
      status: "success",
      retryDecision: "stop",
      failoverReason: null,
    };
    await expect(recordAttemptSafely(env, input)).resolves.toBe(false);
  });

  it("reports a written attempt row as written", async () => {
    const { db } = fakeDb((sql) => (sql.includes("INSERT INTO provider_attempts") ? { changes: 1 } : undefined));
    const env = { DB: db } as unknown as Env;
    const written = await recordAttemptSafely(env, {
      runId: "run_1",
      taskId: null,
      agentRunId: "ar_1",
      agentId: "agt_1",
      attempt: 1,
      route: { provider: "gemini", model: "flash-lite" },
      status: "success",
      retryDecision: "stop",
      failoverReason: null,
    });
    expect(written).toBe(true);
  });

  it("releases a reservation abandoned by a crashed worker without counting it as usage", async () => {
    const stale = { id: "use_old", provider: "gemini", quota_metadata: JSON.stringify({ pools: [{ metric: "requests", window: "day", window_key: "2026-12-07", amount: 1 }] }) };
    const fresh = { id: "use_new", provider: "gemini", quota_metadata: JSON.stringify({ pools: [{ metric: "requests", window: "day", window_key: "2026-12-07", amount: 1 }] }) };
    const state = { reserved: 2, used: 4, abandoned: [] as string[] };
    const { db, calls } = fakeDb((sql, params) => {
      if (sql.includes("FROM usage_ledger") && sql.includes("settled_at IS NULL")) {
        const cutoff = String(params[0]);
        return cutoff > "2026-12-07T12:00:00.000Z" ? [stale] : [stale, fresh];
      }
      if (sql.includes("SET status = 'abandoned'")) {
        state.abandoned.push(String(params[1]));
        return { changes: 1 };
      }
      if (sql.includes("reserved = MAX(0, reserved - ?)")) {
        state.reserved = Math.max(0, state.reserved - Number(params[0]));
        return { changes: 1 };
      }
      return undefined;
    });
    const env = { DB: db } as unknown as Env;

    const result = await releaseStaleReservations(env, { olderThanMs: 15 * 60_000, now: new Date("2026-12-07T12:30:00.000Z") });
    expect(result.released).toBe(1);
    expect(result.ids).toEqual(["use_old"]);
    expect(state.reserved).toBe(1); // the hold is released
    expect(state.used).toBe(4); // abandoned work never becomes usage
    expect(calls.some((c) => c.sql.includes("used = used +"))).toBe(false);
  });

  it("leaves a reservation alone until the grace period has passed", async () => {
    const { db } = fakeDb((sql) => (sql.includes("FROM usage_ledger") ? [] : undefined));
    const env = { DB: db } as unknown as Env;
    const result = await releaseStaleReservations(env, { olderThanMs: 15 * 60_000, now: new Date("2026-12-07T12:00:00.000Z") });
    expect(result.released).toBe(0);
  });
});

/**
 * The same conditional-update double the Phase 3 suite uses, so the race is exercised against the SQL
 * the real reservation issues rather than a simplified imitation of it.
 */
interface Bucket { provider: string; metric: string; window: string; window_key: string; used: number; reserved: number; cap: number | null }
interface LedgerRow { provider: string; quota_metadata: string; settled_at: string | null; status?: string; tokens_prompt?: number }

/** A D1 double that implements the conditional-update semantics the real reservation relies on. */
function poolDb() {
  const buckets = new Map<string, Bucket>();
  const ledger = new Map<string, LedgerRow>();
  const calls: { sql: string; params: unknown[] }[] = [];
  const key = (p: unknown[], at: number) => [p[at], p[at + 1], p[at + 2], p[at + 3]].join("|");

  const handler = (sql: string, p: unknown[]) => {
    calls.push({ sql, params: p });
    const s = sql.replace(/\s+/g, " ").trim();
    if (s.startsWith("INSERT OR IGNORE INTO quota_buckets")) {
      const b: Bucket = { provider: p[0] as string, metric: p[1] as string, window: p[2] as string, window_key: p[3] as string, used: 0, reserved: 0, cap: p[4] as number | null };
      if (!buckets.has(key(p, 0))) buckets.set(key(p, 0), b);
      return { changes: 1 };
    }
    if (s.startsWith("UPDATE quota_buckets SET cap =")) {
      const b = buckets.get(key(p, 2));
      if (b) b.cap = p[0] as number | null;
      return { changes: b ? 1 : 0 };
    }
    if (s.startsWith("UPDATE quota_buckets SET reserved = reserved + ?")) {
      const b = buckets.get(key(p, 2));
      const amount = p[0] as number;
      if (!b) return { changes: 0 };
      if (b.cap !== null && b.used + b.reserved + amount > b.cap) return { changes: 0 };
      b.reserved += amount;
      return { changes: 1 };
    }
    if (s.startsWith("UPDATE quota_buckets SET reserved = MAX(0, reserved - ?), used = used + ?")) {
      const b = buckets.get(key(p, 3));
      if (!b) return { changes: 0 };
      b.reserved = Math.max(0, b.reserved - (p[0] as number));
      b.used += p[1] as number;
      return { changes: 1 };
    }
    if (s.startsWith("UPDATE quota_buckets SET reserved = MAX(0, reserved - ?)")) {
      const b = buckets.get(key(p, 2));
      if (!b) return { changes: 0 };
      b.reserved = Math.max(0, b.reserved - (p[0] as number));
      return { changes: 1 };
    }
    if (s.startsWith("SELECT provider, quota_metadata, settled_at FROM usage_ledger")) {
      const row = ledger.get(p[0] as string);
      return row ? [{ provider: row.provider, quota_metadata: row.quota_metadata, settled_at: row.settled_at }] : [];
    }
    if (s.startsWith("INSERT INTO usage_ledger")) {
      ledger.set(p[0] as string, { provider: p[1] as string, quota_metadata: p[4] as string, settled_at: null });
      return { changes: 1 };
    }
    if (s.startsWith("UPDATE usage_ledger")) {
      const row = ledger.get(p[7] as string);
      if (!row || row.settled_at) return { changes: 0 };
      row.settled_at = p[6] as string;
      row.status = p[0] as string;
      row.tokens_prompt = p[3] as number;
      return { changes: 1 };
    }
    return undefined;
  };

  const db = {
    prepare(sql: string) {
      const stmt = {
        _params: [] as unknown[],
        bind(...params: unknown[]) { stmt._params = params; return stmt; },
        async first<T>() {
          const out = handler(sql, stmt._params);
          return (out as T) ?? null;
        },
        async all<T>() { const out = handler(sql, stmt._params); return { results: (Array.isArray(out) ? out : out ? [out] : []) as T[] }; },
        async run() {
          const out = handler(sql, stmt._params) as { changes?: number } | undefined;
          return { success: true, results: [], meta: { changes: out?.changes ?? 0 } };
        },
      };
      return stmt;
    },
  };
  return { env: { DB: db } as unknown as Env, buckets, ledger, calls };
}


describe("Phase 5.2 concurrent admission", () => {
  it("gives the last units of the hard cap to exactly one of two competing requests", async () => {
    const { env, buckets } = poolDb();
    // FreeModel is at 790,355 of 850,000, so 59,645 tokens are left for critical work.
    await reserveCall(env, "freemodel", "gpt-6.2-astra", null, { tokens: 790355, critical: true });
    const results = await Promise.all([
      reserveCall(env, "freemodel", "gpt-6.2-astra", null, { tokens: 40000, critical: true }).then(() => "ok" as const, () => "rejected" as const),
      reserveCall(env, "freemodel", "claude-haiku-5.5", null, { tokens: 40000, critical: true }).then(() => "ok" as const, () => "rejected" as const),
    ]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    const tokenBucket = [...buckets.values()].find((b) => b.provider === "freemodel" && b.metric === "tokens")!;
    expect(tokenBucket.used + tokenBucket.reserved).toBeLessThanOrEqual(850000);
  });
});
