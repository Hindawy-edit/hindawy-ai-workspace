import type { Env } from "../env";
import type { ProviderAdapter } from "./types";
import { MockProvider } from "./mock";
import { OpenRouterProvider } from "./openrouter";
import { GeminiProvider } from "./gemini";
import { GroqProvider } from "./groq";
import { CloudflareAIProvider } from "./cloudflare";
import { NvidiaTrialProvider } from "./nvidia";
import { OpenAICompatibleProvider } from "./openaiCompatible";

export function getProvider(env: Env, providerId: string): ProviderAdapter {
  switch (providerId) {
    case "openrouter":
      return new OpenRouterProvider(env);
    case "gemini":
      return new GeminiProvider(env);
    case "groq":
      return new GroqProvider(env);
    case "cloudflare":
      return new CloudflareAIProvider(env);
    case "nvidia_nim_trial":
      return new NvidiaTrialProvider(env);
    case "zai":
      return new OpenAICompatibleProvider({
        id: "zai",
        secretName: "ZAI_API_KEY",
        key: () => env.ZAI_API_KEY,
        base: () => env.ZAI_BASE_URL ?? "https://api.z.ai/api/paas/v4",
      });
    case "bigmodel":
      return new OpenAICompatibleProvider({
        id: "bigmodel",
        secretName: "BIGMODEL_API_KEY",
        key: () => env.BIGMODEL_API_KEY,
        base: () => env.BIGMODEL_BASE_URL ?? "https://open.bigmodel.cn/api/paas/v4",
      });
    case "freemodel":
      return new OpenAICompatibleProvider({
        id: "freemodel",
        secretName: "FREEMODEL_API_KEY",
        key: () => env.FREEMODEL_API_KEY,
        base: () => env.FREEMODEL_BASE_URL ?? "https://freemodel.in/v1",
      });
    case "mock":
      return new MockProvider();
    default:
      throw new Error(`Unknown provider: ${providerId}`);
  }
}

/** In mock mode every model call is served by the fixture provider, and is labelled as such. */
export function isMockMode(env: Env): boolean {
  return (env.PROVIDER_MODE ?? "mock") !== "live";
}

export { MockProvider, OpenRouterProvider, GeminiProvider, GroqProvider, CloudflareAIProvider, NvidiaTrialProvider, OpenAICompatibleProvider };
