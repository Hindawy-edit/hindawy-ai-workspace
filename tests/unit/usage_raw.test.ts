import { describe, expect, it } from "vitest";
import { OpenAICompatibleProvider } from "../../src/worker/providers/openaiCompatible";

describe("provider usage capture", () => {
  it("keeps the whole usage object, not only the two token counts", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 34,
            total_tokens: 1234,
            cache_read_input_tokens: 900,
            cache_creation_input_tokens: 0,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    try {
      const provider = new OpenAICompatibleProvider({
        id: "freemodel",
        secretName: "FREEMODEL_API_KEY",
        key: () => "test-key-not-a-secret",
        base: () => "https://example.invalid/v1",
      });
      const result = await provider.chat({
        model: "claude-haiku-5.5",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(result.usage.prompt).toBe(1200);
      expect(result.usage.completion).toBe(34);
      // The cache fields are the whole point: without them the ledger cannot be reconciled with a
      // provider console that reports cache reads separately from input tokens.
      expect(result.usage.raw).toMatchObject({
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 0,
        total_tokens: 1234,
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  it("leaves raw undefined when the provider reports no usage at all", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    try {
      const provider = new OpenAICompatibleProvider({
        id: "freemodel",
        secretName: "FREEMODEL_API_KEY",
        key: () => "test-key-not-a-secret",
        base: () => "https://example.invalid/v1",
      });
      const result = await provider.chat({
        model: "claude-haiku-5.5",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(result.usage.prompt).toBe(0);
      expect(result.usage.raw).toBeUndefined();
    } finally {
      globalThis.fetch = original;
    }
  });
});
