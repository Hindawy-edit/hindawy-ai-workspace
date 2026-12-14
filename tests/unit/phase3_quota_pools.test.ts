import { describe, expect, it } from "vitest";
import { PROVIDER_POOLS, cycleKey, reserveCall, settleCall, windowBounds, windowKeyFor } from "../../src/worker/quota";
import type { Env } from "../../src/worker/env";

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

const total = (b: Map<string, Bucket>, provider: string, metric: string) =>
  [...b.values()].filter((x) => x.provider === provider && x.metric === metric).reduce((n, x) => n + x.reserved + x.used, 0);

describe("provider-wide pools (3.1)", () => {
  it("caps FreeModel at 850,000 tokens per 30-day cycle, stopping ordinary work at 85%", () => {
    const tokens = PROVIDER_POOLS.freemodel.find((p) => p.metric === "tokens")!;
    expect(tokens.window).toBe("cycle");
    expect(tokens.cap).toBe(850000);
    expect(tokens.softCap).toBe(722500);
    // The same 30-day cycle keeps one key; the next cycle gets its own.
    expect(cycleKey(new Date("2026-12-07T00:00:00Z"))).toBe(cycleKey(new Date("2026-12-20T00:00:00Z")));
    expect(cycleKey(new Date("2026-12-27T00:00:00Z"))).not.toBe(cycleKey(new Date("2026-12-20T00:00:00Z")));
  });

  it("keeps OpenRouter soft and hard caps on one account pool", () => {
    const day = PROVIDER_POOLS.openrouter.find((p) => p.window === "day")!;
    expect(day.softCap).toBe(35);
    expect(day.cap).toBe(50);
  });

  it("enforces a monthly and a daily credit budget for Tavily", () => {
    const windows = PROVIDER_POOLS.tavily.map((p) => p.window);
    expect(windows).toContain("day");
    expect(windows).toContain("month");
    expect(PROVIDER_POOLS.tavily.find((p) => p.window === "month")!.cap).toBe(1000);
  });

  it("never invents a daily number for Gemini", () => {
    expect(PROVIDER_POOLS.gemini.find((p) => p.window === "day")!.cap).toBeNull();
  });
});

describe("atomic reservation (3.2)", () => {
  it("cannot oversubscribe a shared token pool under concurrency", async () => {
    const { env, buckets } = poolDb();
    const attempts = Array.from({ length: 20 }, () =>
      reserveCall(env, "freemodel", "gpt-6.2-astra", null, { tokens: 100000, critical: true }).then(
        () => "ok" as const,
        () => "rejected" as const,
      ),
    );
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r === "ok")).toHaveLength(8);
    expect(total(buckets, "freemodel", "tokens")).toBe(800000);
  });

  it("shares one pool across every model on the same provider", async () => {
    const { env, buckets } = poolDb();
    await reserveCall(env, "freemodel", "gpt-6.2-astra", null, { tokens: 1000 });
    await reserveCall(env, "freemodel", "claude-haiku-5.5", null, { tokens: 1000 });
    const tokenBuckets = [...buckets.values()].filter((b) => b.provider === "freemodel" && b.metric === "tokens");
    expect(tokenBuckets).toHaveLength(1);
    expect(tokenBuckets[0].reserved).toBe(2000);
  });

  it("keeps separate pools for separate providers", async () => {
    const { env, buckets } = poolDb();
    await reserveCall(env, "freemodel", "gpt-6.2-astra", null, { tokens: 1000 });
    await reserveCall(env, "groq", "llama", null, { tokens: 1000 });
    expect(total(buckets, "freemodel", "tokens")).toBe(1000);
    const groqTokens = [...buckets.values()].filter((b) => b.provider === "groq" && b.metric === "tokens");
    expect(groqTokens).toHaveLength(2); // its own minute and day windows, never FreeModel's
    expect(groqTokens.every((b) => b.reserved === 1000)).toBe(true);
  });

  it("rejects a reservation that would cross the soft cap, and lets critical work use the hard cap", async () => {
    const { env } = poolDb();
    for (let i = 0; i < 7; i++) await reserveCall(env, "freemodel", "m", null, { tokens: 100000 });
    await expect(reserveCall(env, "freemodel", "m", null, { tokens: 100000 })).rejects.toMatchObject({ code: "quota_exhausted" });
    await expect(reserveCall(env, "freemodel", "m", null, { tokens: 100000, critical: true })).resolves.toBeTruthy();
  });

  it("makes no ledger row and no provider request when the reservation is rejected", async () => {
    const { env, calls, ledger } = poolDb();
    for (let i = 0; i < 8; i++) await reserveCall(env, "freemodel", "m", null, { tokens: 100000, critical: true });
    const before = calls.length;
    await expect(reserveCall(env, "freemodel", "m", null, { tokens: 100000, critical: true })).rejects.toBeTruthy();
    expect(ledger.size).toBe(8);
    expect(calls.slice(before).some((c) => c.sql.includes("INSERT INTO usage_ledger"))).toBe(false);
  });
});

describe("settlement (3.3)", () => {
  it("replaces the token reservation with the provider-reported usage, exactly once", async () => {
    const { env, buckets } = poolDb();
    const reservation = await reserveCall(env, "freemodel", "m", null, { tokens: 100000, critical: true });
    await settleCall(env, reservation.id, { status: "success", tokensPrompt: 30, tokensCompletion: 10 });
    await settleCall(env, reservation.id, { status: "success", tokensPrompt: 999, tokensCompletion: 999 });
    const token = [...buckets.values()].find((b) => b.provider === "freemodel" && b.metric === "tokens")!;
    expect(token.reserved).toBe(0);
    expect(token.used).toBe(40);
  });

  it("keeps a failed attempt accounted for", async () => {
    const { env, buckets, ledger } = poolDb();
    const reservation = await reserveCall(env, "openrouter", "vendor/model:free", "run-1");
    await settleCall(env, reservation.id, { status: "failed", httpStatus: 503 });
    const requests = [...buckets.values()].filter((b) => b.provider === "openrouter" && b.metric === "requests");
    expect(requests.reduce((n, b) => n + b.used, 0)).toBe(2); // minute + day both consumed
    expect(ledger.get(reservation.id)?.status).toBe("failed");
  });
});

describe("a new pool is seeded from history (4.1)", () => {
  it("covers exactly the span its window key names", () => {
    const day = windowBounds("day", new Date("2026-12-07T13:45:12.000Z"));
    expect(day.start).toBe("2026-12-07T00:00:00.000Z");
    expect(day.end).toBe("2026-12-08T00:00:00.000Z");
    const cycle = windowBounds("cycle", new Date("2026-12-07T13:45:12.000Z"));
    expect(windowKeyFor("cycle", new Date(cycle.start))).toBe(windowKeyFor("cycle", new Date("2026-12-07T13:45:12.000Z")));
    expect(cycle.end).toBe("2026-12-27T00:00:00.000Z");
  });
});
