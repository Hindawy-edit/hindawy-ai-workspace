import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";
import { ProviderError } from "./types";
import type { Env } from "../env";

/**
 * Cloudflare Workers AI. The free allocation is 10000 Neurons per day shared across all
 * Workers AI models: a compute allowance, not a request count, so it is tracked as
 * Neurons. A model that requires the Workers Paid plan fails on a free-plan account,
 * which makes a successful live call the only evidence a model is usable here.
 */
export class CloudflareAIProvider implements ProviderAdapter {
  id = "cloudflare" as const;
  missingSecret = "CLOUDFLARE_API_TOKEN";

  constructor(private env: Env) {}

  isConfigured(): boolean {
    return Boolean(this.env.CLOUDFLARE_API_TOKEN && this.env.CLOUDFLARE_ACCOUNT_ID);
  }

  private account(): string {
    if (!this.env.CLOUDFLARE_ACCOUNT_ID) {
      throw new ProviderError("cloudflare", 409, "CLOUDFLARE_ACCOUNT_ID is not configured", false);
    }
    return this.env.CLOUDFLARE_ACCOUNT_ID;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (!this.env.CLOUDFLARE_API_TOKEN) {
      throw new ProviderError("cloudflare", 409, "CLOUDFLARE_API_TOKEN is not configured", false);
    }
    const started = Date.now();
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      temperature: req.temperature ?? 0.3,
      max_tokens: req.maxTokens ?? 1024,
    };
    if (req.json) body.response_format = { type: "json_object" };

    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.account()}/ai/v1/chat/completions`, {
      method: "POST",
      signal: req.signal,
      headers: { authorization: `Bearer ${this.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await safeText(res);
      const retriable = res.status === 429 || res.status >= 500;
      throw new ProviderError("cloudflare", res.status, `Cloudflare Workers AI ${res.status}: ${detail.slice(0, 300)}`, retriable);
    }

    const json = (await res.json()) as {
      result?: { response?: string };
      choices?: { message?: { content?: string; reasoning?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const message = json.choices?.[0]?.message;
    const text = message?.content ?? json.result?.response ?? "";
    if (!text) {
      // Reasoning models on Workers AI spend max_tokens on reasoning first. When the budget runs
      // out the answer is empty while `reasoning` is not, so this is a budget problem, not an
      // outage: the caller retries once with a larger budget.
      if (message?.reasoning) {
        throw new ProviderError("cloudflare", 502, "Workers AI returned reasoning but no content (raise max_tokens)", true);
      }
      throw new ProviderError("cloudflare", 502, "Workers AI returned an empty completion", true);
    }

    return {
      text,
      usage: { prompt: json.usage?.prompt_tokens ?? 0, completion: json.usage?.completion_tokens ?? 0 },
      finishReason: json.choices?.[0]?.finish_reason ?? "stop",
      latencyMs: Date.now() - started,
      provider: "cloudflare",
      model: req.model,
    };
  }

  /** Neuron consumption per model is not published as a per-call price, so pricing stays unverified. */
  async listModels(): Promise<RemoteModel[]> {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.account()}/ai/models/search?per_page=100`, {
      headers: { authorization: `Bearer ${this.env.CLOUDFLARE_API_TOKEN}` },
    });
    if (!res.ok) throw new ProviderError("cloudflare", res.status, `Workers AI model list ${res.status}`, res.status >= 500);
    const json = (await res.json()) as { result?: { name?: string }[] };
    return (json.result ?? []).map((m) => ({
      id: m.name ?? "",
      label: m.name ?? "",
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
