import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";
import { ProviderError } from "./types";
import type { Env } from "../env";

/**
 * Direct NVIDIA NIM endpoints, isolated as provider `nvidia_nim_trial`.
 *
 * NVIDIA's API Trial Terms allow trial use only for prototyping, research, development
 * and testing, and exclude production. This adapter therefore exists for smoke tests and
 * benchmarks only: the routing policy blocks it whenever the app runs in production mode
 * and no end-user traffic is ever routed here.
 */
export class NvidiaTrialProvider implements ProviderAdapter {
  id = "nvidia_nim_trial" as const;
  missingSecret = "NVIDIA_API_KEY";

  constructor(private env: Env) {}

  isConfigured(): boolean {
    return Boolean(this.env.NVIDIA_API_KEY);
  }

  private base(): string {
    return this.env.NVIDIA_BASE_URL ?? "https://integrate.api.nvidia.com/v1";
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (!this.env.NVIDIA_API_KEY) {
      throw new ProviderError("nvidia_nim_trial", 409, "NVIDIA_API_KEY is not configured", false);
    }
    const started = Date.now();
    const res = await fetch(`${this.base()}/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: { authorization: `Bearer ${this.env.NVIDIA_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: req.model,
        messages: req.messages,
        temperature: req.temperature ?? 0.3,
        max_tokens: req.maxTokens ?? 512,
        stream: false,
      }),
    });

    if (!res.ok) {
      const detail = await safeText(res);
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderError("nvidia_nim_trial", res.status, `NVIDIA NIM ${res.status}: ${detail.slice(0, 300)}`, retriable);
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = json.choices?.[0]?.message?.content ?? "";
    if (!text) throw new ProviderError("nvidia_nim_trial", 502, "NVIDIA NIM returned an empty completion", true);

    return {
      text,
      usage: { prompt: json.usage?.prompt_tokens ?? 0, completion: json.usage?.completion_tokens ?? 0 },
      finishReason: json.choices?.[0]?.finish_reason ?? "stop",
      latencyMs: Date.now() - started,
      provider: "nvidia_nim_trial",
      model: req.model,
    };
  }

  async listModels(): Promise<RemoteModel[]> {
    if (!this.env.NVIDIA_API_KEY) throw new ProviderError("nvidia_nim_trial", 409, "NVIDIA_API_KEY is not configured", false);
    const res = await fetch(`${this.base()}/models`, { headers: { authorization: `Bearer ${this.env.NVIDIA_API_KEY}` } });
    if (!res.ok) throw new ProviderError("nvidia_nim_trial", res.status, `NVIDIA model list ${res.status}`, res.status >= 500);
    const json = (await res.json()) as { data?: { id: string }[] };
    return (json.data ?? []).map((m) => ({
      id: m.id,
      label: m.id,
      promptPrice: -1,
      completionPrice: -1,
      pricingVerified: false,
      contextLength: 0,
      inputModalities: ["text"],
      outputModalities: ["text"],
      supportedParameters: ["temperature", "max_tokens"],
    }));
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}
