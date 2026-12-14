import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";
import { ProviderError } from "./types";
import type { Env } from "../env";

interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string; request?: string; image?: string };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
}

export class OpenRouterProvider implements ProviderAdapter {
  id = "openrouter" as const;
  missingSecret = "OPENROUTER_API_KEY";

  constructor(private env: Env) {}

  isConfigured(): boolean {
    return Boolean(this.env.OPENROUTER_API_KEY);
  }

  private base(): string {
    return this.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (!this.env.OPENROUTER_API_KEY) {
      throw new ProviderError("openrouter", 409, "OPENROUTER_API_KEY is not configured", false);
    }
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.3,
      max_tokens: req.maxTokens ?? 1500,
      stream: false,
    };
    if (req.json) body.response_format = { type: "json_object" };

    const res = await fetch(`${this.base()}/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: {
        authorization: `Bearer ${this.env.OPENROUTER_API_KEY}`,
        "content-type": "application/json",
        "HTTP-Referer": "https://hindawy-ai-workspace.invalid",
        "X-Title": "HINDAWY AI WORKSPACE",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await safeText(res);
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderError("openrouter", res.status, `OpenRouter ${res.status}: ${detail.slice(0, 300)}`, retriable);
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string; reasoning?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = json.choices?.[0]?.message?.content ?? "";
    if (!text) {
      // Reasoning models spend the whole budget on reasoning when max_tokens is small and then
      // return no content. Say so instead of reporting a generic empty completion.
      const reasoning = json.choices?.[0]?.message?.reasoning ?? "";
      throw new ProviderError(
        "openrouter",
        502,
        reasoning ? "OpenRouter returned reasoning but no content (raise max_tokens)" : "OpenRouter returned an empty completion",
        true,
      );
    }

    return {
      text,
      usage: { prompt: json.usage?.prompt_tokens ?? 0, completion: json.usage?.completion_tokens ?? 0 },
      finishReason: json.choices?.[0]?.finish_reason ?? "stop",
      latencyMs: Date.now() - started,
      provider: "openrouter",
      model: req.model,
    };
  }

  async listModels(): Promise<RemoteModel[]> {
    const res = await fetch(`${this.base()}/models`);
    if (!res.ok) throw new ProviderError("openrouter", res.status, `OpenRouter model catalog ${res.status}`, res.status >= 500);
    const json = (await res.json()) as { data?: OpenRouterModel[] };
    return (json.data ?? []).map((m) => ({
      id: m.id,
      label: m.name ?? m.id,
      promptPrice: Number(m.pricing?.prompt ?? "0"),
      completionPrice: Number(m.pricing?.completion ?? "0"),
      contextLength: m.context_length ?? 0,
      inputModalities: m.architecture?.input_modalities ?? ["text"],
      outputModalities: m.architecture?.output_modalities ?? ["text"],
      supportedParameters: m.supported_parameters ?? [],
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
