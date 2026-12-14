import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";
import { ProviderError } from "./types";
import type { Env } from "../env";

/**
 * Groq, OpenAI-compatible. Free tier snapshot (2026-12-04): 30 RPM, 1000 RPD,
 * 8000 TPM, 200000 TPD for the listed chat models. The token caps bind long before
 * the request caps, so token spend is recorded on every call.
 * Commercial-use eligibility for the free tier is recorded as needs_review.
 */
export class GroqProvider implements ProviderAdapter {
  id = "groq" as const;
  missingSecret = "GROQ_API_KEY";

  constructor(private env: Env) {}

  isConfigured(): boolean {
    return Boolean(this.env.GROQ_API_KEY);
  }

  private base(): string {
    return this.env.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1";
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (!this.env.GROQ_API_KEY) {
      throw new ProviderError("groq", 409, "GROQ_API_KEY is not configured", false);
    }
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.3,
      max_tokens: req.maxTokens ?? 1024,
      stream: false,
    };
    if (req.json) body.response_format = { type: "json_object" };

    const res = await fetch(`${this.base()}/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: { authorization: `Bearer ${this.env.GROQ_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await safeText(res);
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderError("groq", res.status, `Groq ${res.status}: ${detail.slice(0, 300)}`, retriable);
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = json.choices?.[0]?.message?.content ?? "";
    if (!text) throw new ProviderError("groq", 502, "Groq returned an empty completion", true);

    return {
      text,
      usage: { prompt: json.usage?.prompt_tokens ?? 0, completion: json.usage?.completion_tokens ?? 0 },
      finishReason: json.choices?.[0]?.finish_reason ?? "stop",
      latencyMs: Date.now() - started,
      provider: "groq",
      model: req.model,
    };
  }

  /**
   * Groq's model list carries no prices. Everything comes back with pricingVerified
   * false so a catalogue sync can never mark a model free on its own: free rows are
   * only created from documented evidence in a seed migration.
   */
  async listModels(): Promise<RemoteModel[]> {
    if (!this.env.GROQ_API_KEY) throw new ProviderError("groq", 409, "GROQ_API_KEY is not configured", false);
    const res = await fetch(`${this.base()}/models`, {
      headers: { authorization: `Bearer ${this.env.GROQ_API_KEY}` },
    });
    if (!res.ok) throw new ProviderError("groq", res.status, `Groq model list ${res.status}`, res.status >= 500);
    const json = (await res.json()) as { data?: { id: string; context_window?: number }[] };
    return (json.data ?? []).map((m) => ({
      id: m.id,
      label: m.id,
      promptPrice: -1,
      completionPrice: -1,
      pricingVerified: false,
      contextLength: m.context_window ?? 0,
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
