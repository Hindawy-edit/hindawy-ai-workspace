import { describe, expect, it } from "vitest";
import { attemptUsageFrom, normalizeUsage } from "../../src/worker/providers/usage";

describe("usage normalization", () => {
  it("reads standard prompt, completion and total", () => {
    const u = normalizeUsage({ prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 });
    expect(u).toMatchObject({ prompt: 120, completion: 30, total: 150, breakdown: "complete", source: "provider" });
  });

  it("keeps cache reads separate and never adds them to prompt tokens", () => {
    const u = normalizeUsage({
      prompt_tokens: 2000,
      completion_tokens: 100,
      total_tokens: 2100,
      prompt_tokens_details: { cached_tokens: 1800 },
    });
    expect(u.prompt).toBe(2000);
    expect(u.cacheRead).toBe(1800);
    expect(u.total).toBe(2100);
  });

  it("reads Anthropic-style cache fields when the gateway sends them", () => {
    const u = normalizeUsage({
      prompt_tokens: 10,
      completion_tokens: 5,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 20,
    });
    expect(u.cacheRead).toBe(900);
    expect(u.cacheCreation).toBe(20);
    expect(u.prompt).toBe(10);
  });

  it("keeps a total without inventing a breakdown", () => {
    const u = normalizeUsage({ total_tokens: 500 });
    expect(u).toMatchObject({ prompt: null, completion: null, total: 500, breakdown: "total_only" });
  });

  it("reports missing usage as missing, not as zero", () => {
    const u = normalizeUsage(undefined);
    expect(u).toMatchObject({ prompt: null, completion: null, total: null, breakdown: "missing", source: "none" });
  });

  it("reports an unreadable body as malformed, not as zero", () => {
    for (const raw of ["nope", 42, [], {}, { input_tokens: 100, output_tokens: 20 }]) {
      const u = normalizeUsage(raw);
      expect(u.prompt).toBeNull();
      expect(u.source).toBe("none");
      expect(["malformed"]).toContain(u.breakdown);
    }
  });

  it("distinguishes a reported zero from a missing field", () => {
    const u = normalizeUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
    expect(u).toMatchObject({ prompt: 0, completion: 0, breakdown: "complete", source: "provider" });
  });

  // Gemini's adapter passes usageMetadata through untouched, so its own key names reach this normalizer.
  it("reads Gemini's own usage keys instead of calling them unreadable", () => {
    const u = normalizeUsage({ promptTokenCount: 119, candidatesTokenCount: 29, totalTokenCount: 148 });
    expect(u).toMatchObject({ prompt: 119, completion: 29, total: 148, breakdown: "complete", source: "provider" });
  });

  it("keeps the adapter's numbers when the raw object cannot be read", () => {
    const u = attemptUsageFrom({ prompt: 100, completion: 20, raw: { input_tokens: 100, output_tokens: 20 } });
    expect(u).toMatchObject({ prompt: 100, completion: 20, source: "provider", breakdown: "complete" });
  });

  it("records a call that reported nothing as no usage, not as a zero estimate", () => {
    expect(attemptUsageFrom({ prompt: 0, completion: 0 })).toBeUndefined();
  });

  it("carries a Gemini answer through as provider-reported", () => {
    const u = attemptUsageFrom({
      prompt: 119,
      completion: 29,
      raw: { promptTokenCount: 119, candidatesTokenCount: 29, totalTokenCount: 148 },
    });
    expect(u).toMatchObject({ prompt: 119, completion: 29, total: 148, source: "provider" });
  });
});
