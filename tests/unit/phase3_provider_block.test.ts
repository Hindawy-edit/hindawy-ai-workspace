import { describe, expect, it } from "vitest";
import { blockProvider, blockedProviders, providerCapacity } from "../../src/worker/quota";
import type { Env } from "../../src/worker/env";
import { fakeDb } from "../helpers/fakeD1";

function envWith(blocks: { provider: string; reason: string }[] = []) {
  const { db, calls } = fakeDb((sql) => {
    const text = sql.replace(/\s+/g, " ").trim();
    if (text.startsWith("SELECT provider, reason FROM provider_quota_blocks")) return blocks;
    if (text.startsWith("INSERT INTO provider_quota_blocks")) return { changes: 1 };
    if (sql.includes("SELECT provider, COUNT(*) AS c FROM usage_ledger")) return [];
    return undefined;
  });
  return { env: { DB: db } as unknown as Env, calls };
}

describe("provider-wide quota block (3.4)", () => {
  it("records the block against the provider and the window it applies to", async () => {
    const { env, calls } = envWith();
    await blockProvider(env, "openrouter", "day", "account quota spent");
    const insert = calls.find((c) => c.sql.includes("INSERT INTO provider_quota_blocks"));
    expect(insert).toBeTruthy();
    expect(insert?.params[0]).toBe("openrouter");
    expect(insert?.params[1]).toBe("day");
  });

  it("reports a blocked provider as having no capacity, so every model on it is skipped", async () => {
    const { env } = envWith([{ provider: "openrouter", reason: "account quota spent" }]);
    const capacity = await providerCapacity(env);
    expect(capacity.get("openrouter")?.exhausted).toBe(true);
    expect(capacity.get("gemini")?.exhausted).toBe(false);
  });

  it("does not block a provider with no recorded exhaustion", async () => {
    const { env } = envWith([]);
    expect((await blockedProviders(env)).size).toBe(0);
  });
});
