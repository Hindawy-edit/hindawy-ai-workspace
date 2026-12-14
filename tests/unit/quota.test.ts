import { describe, expect, it } from "vitest";
import { PROVIDER_LIMITS, PROVIDER_POOLS, dayKey, minuteKey, reserveCall, settleCall } from "../../src/worker/quota";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

/**
 * The provider pool a fake database reports as already spent. reserveCall now reserves against an
 * atomic bucket instead of counting ledger rows, so a spent pool is expressed as a conditional
 * update that matches nothing.
 */
function envWith(counts: { day?: number; minute?: number }) {
  const spent = { day: counts.day ?? 0, minute: counts.minute ?? 0 };
  const { db, calls } = fakeDb((sql) => {
    if (sql.includes("UPDATE quota_buckets SET reserved = reserved + ?")) {
      const last = calls[calls.length - 1]?.params ?? [];
      const provider = String(last[2]);
      const metric = String(last[3]);
      const window = String(last[4]);
      const pool = (PROVIDER_POOLS[provider] ?? []).find((p) => p.metric === metric && p.window === window);
      const cap = pool ? (pool.softCap ?? pool.cap ?? null) : null;
      const used = window === "minute" ? spent.minute : spent.day;
      if (cap === null) return { changes: 1 };
      return used >= cap ? { changes: 0 } : { changes: 1 };
    }
    if (sql.includes("COUNT(*) AS c")) return [{ c: counts.day ?? 0 }];
    return undefined;
  });
  return { env: { DB: db } as unknown as Env, calls };
}

describe("provider free-tier limits", () => {
  it("records the documented OpenRouter free limits", () => {
    expect(PROVIDER_LIMITS.openrouter.perDay).toBe(50);
    expect(PROVIDER_LIMITS.openrouter.perMinute).toBe(20);
  });

  it("tracks Gemini without hard-coding a daily number", () => {
    expect(PROVIDER_LIMITS.gemini.perDay).toBeNull();
    expect(PROVIDER_LIMITS.gemini.note.toLowerCase()).toContain("tracks");
  });

  it("keeps a self-imposed daily guard for Tavily", () => {
    expect(PROVIDER_LIMITS.tavily.perDay).toBe(33);
  });
});

describe("reserveCall", () => {
  it("refuses a call once the daily limit is reached", async () => {
    const { env } = envWith({ day: 50, minute: 0 });
    await expect(reserveCall(env, "openrouter", "vendor/model:free", null)).rejects.toMatchObject({
      code: "quota_exhausted",
      status: 429,
    });
  });

  it("refuses a call once the per-minute limit is reached", async () => {
    const { env } = envWith({ day: 1, minute: 20 });
    await expect(reserveCall(env, "openrouter", "vendor/model:free", null)).rejects.toMatchObject({
      code: "quota_exhausted",
    });
  });

  it("reserves a ledger row before the provider call", async () => {
    const { env, calls } = envWith({ day: 3, minute: 1 });
    const reservation = await reserveCall(env, "openrouter", "vendor/model:free", "run-1");
    expect(reservation.id.startsWith("use")).toBe(true);
    expect(reservation.provider).toBe("openrouter");
    const insert = calls.find((c) => c.sql.includes("INSERT INTO usage_ledger"));
    expect(insert).toBeTruthy();
    expect(insert?.sql).toContain("'reserved'");
    expect(insert?.params[1]).toBe("openrouter");
  });

  it("rejects an unknown provider", async () => {
    const { env } = envWith({});
    await expect(reserveCall(env, "mystery", "x", null)).rejects.toMatchObject({ code: "unknown_provider" });
  });

  it("does not enforce a daily cap when the provider documents none", async () => {
    const { env } = envWith({ day: 5000, minute: 0 });
    await expect(reserveCall(env, "gemini", "gemini-flash", null)).resolves.toBeTruthy();
  });
});

describe("settleCall", () => {
  it("writes the outcome back to the ledger row", async () => {
    const { env, calls } = envWith({});
    await settleCall(env, "use-1", { status: "success", latencyMs: 120, tokensPrompt: 10, tokensCompletion: 20 });
    const update = calls.find((c) => c.sql.includes("UPDATE usage_ledger"));
    expect(update).toBeTruthy();
    expect(update?.params[0]).toBe("success");
    expect(update?.params[7]).toBe("use-1");
  });
});

describe("day and minute keys", () => {
  it("use UTC so limits reset predictably", () => {
    expect(dayKey(new Date("2026-03-04T23:59:59.000Z"))).toBe("2026-03-04");
    expect(minuteKey(new Date("2026-03-04T23:59:59.000Z"))).toBe("2026-03-04T23:59");
  });
});
