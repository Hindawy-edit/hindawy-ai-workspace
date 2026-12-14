import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";
import { ProviderError } from "./types";

/**
 * A plain OpenAI-compatible chat-completions endpoint (Z.ai, BigModel, and any other provider
 * that speaks the same contract). Nothing provider-specific is assumed: the base URL and the
 * secret name come from the caller, and the model id is passed through untouched.
 */
export class OpenAICompatibleProvider implements ProviderAdapter {
  readonly id: string;
  readonly missingSecret: string;
  private readonly key: () => string | undefined;
  private readonly base: () => string;

  constructor(options: { id: string; secretName: string; key: () => string | undefined; base: () => string }) {
    this.id = options.id;
    this.missingSecret = options.secretName;
    this.key = options.key;
    this.base = options.base;
  }

  isConfigured(): boolean {
    return Boolean(this.key());
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const key = this.key();
    if (!key) throw new ProviderError(this.id, 409, this.missingSecret + " is not configured", false);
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
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await safeText(res);
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderError(this.id, res.status, `${this.id} ${res.status}: ${detail.slice(0, 300)}`, retriable);
    }

    // The gateway names its correlation id x-freemodel-request-id and repeats it as the body id.
    // Both are kept: without one of them a provider-side request log can never be matched to a row.
    const headerRequestId =
      res.headers.get("x-freemodel-request-id") ??
      res.headers.get("x-request-id") ??
      res.headers.get("request-id") ??
      res.headers.get("x-gateway-request-id") ??
      undefined;
    const json = (await res.json()) as {
      id?: string;
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number } & Record<string, unknown>;
    };
    const requestId = headerRequestId ?? (typeof json.id === "string" ? json.id : undefined);
    const text = json.choices?.[0]?.message?.content ?? "";
    if (!text) throw new ProviderError(this.id, 502, this.id + " returned an empty completion", true);

    return {
      text,
      usage: {
        prompt: json.usage?.prompt_tokens ?? 0,
        completion: json.usage?.completion_tokens ?? 0,
        raw: json.usage ? { ...json.usage } : undefined,
      },
      requestId,
      finishReason: json.choices?.[0]?.finish_reason ?? "stop",
      latencyMs: Date.now() - started,
      provider: this.id,
      model: req.model,
    };
  }

  /** The catalogue route is optional for these providers; nothing here claims a price. */
  async listModels(): Promise<RemoteModel[]> {
    const key = this.key();
    if (!key) throw new ProviderError(this.id, 409, this.missingSecret + " is not configured", false);
    const res = await fetch(`${this.base()}/models`, { headers: { authorization: `Bearer ${key}` } });
    if (!res.ok) throw new ProviderError(this.id, res.status, `${this.id} model list ${res.status}`, res.status >= 500);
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
