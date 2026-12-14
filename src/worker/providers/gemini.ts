import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";
import { ProviderError } from "./types";
import type { Env } from "../env";

/** Gemini takes inline bytes with a real MIME type; a data URL carries both, so keep them. */
export function geminiInlineImage(url: string): { inline_data: { mime_type: string; data: string } } {
  const match = /^data:([^;]+);base64,([\s\S]*)$/.exec(url);
  if (match) return { inline_data: { mime_type: match[1], data: match[2] } };
  return { inline_data: { mime_type: "image/jpeg", data: url.replace(/^data:[^;]+;base64,/, "") } };
}

export class GeminiProvider implements ProviderAdapter {
  id = "gemini" as const;
  missingSecret = "GEMINI_API_KEY";

  constructor(private env: Env) {}

  isConfigured(): boolean {
    return Boolean(this.env.GEMINI_API_KEY);
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    if (!this.env.GEMINI_API_KEY) {
      throw new ProviderError("gemini", 409, "GEMINI_API_KEY is not configured", false);
    }
    const started = Date.now();
    const system = req.messages.filter((m) => m.role === "system").map((m) => String(m.content)).join("\n\n");
    const contents = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts:
          typeof m.content === "string"
            ? [{ text: m.content }]
            : m.content.map((p) =>
                p.type === "text" ? { text: p.text } : geminiInlineImage(p.image_url.url),
              ),
      }));

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent?key=${this.env.GEMINI_API_KEY}`,
      {
        method: "POST",
        signal: req.signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: system ? { parts: [{ text: system }] } : undefined,
          contents,
          generationConfig: {
            temperature: req.temperature ?? 0.3,
            maxOutputTokens: req.maxTokens ?? 1500,
            responseMimeType: req.json ? "application/json" : "text/plain",
          },
        }),
      },
    );

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new ProviderError("gemini", res.status, `Gemini ${res.status}: ${detail.slice(0, 300)}`, res.status === 429 || res.status >= 500);
    }
    const requestId = res.headers.get("x-request-id") ?? res.headers.get("request-id") ?? undefined;
    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } & Record<string, unknown>;
    };
    const text = (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    if (!text) throw new ProviderError("gemini", 502, "Gemini returned an empty completion", true);

    return {
      text,
      usage: {
        prompt: json.usageMetadata?.promptTokenCount ?? 0,
        completion: json.usageMetadata?.candidatesTokenCount ?? 0,
        raw: json.usageMetadata ? { ...json.usageMetadata } : undefined,
      },
      requestId,
      finishReason: "stop",
      latencyMs: Date.now() - started,
      provider: "gemini",
      model: req.model,
    };
  }

  async listModels(): Promise<RemoteModel[]> {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${this.env.GEMINI_API_KEY}`,
    );
    if (!res.ok) throw new ProviderError("gemini", res.status, `Gemini model list ${res.status}`, res.status >= 500);
    const json = (await res.json()) as {
      models?: { name?: string; displayName?: string; inputTokenLimit?: number; supportedGenerationMethods?: string[] }[];
    };
    return (json.models ?? []).map((m) => ({
      id: (m.name ?? "").replace(/^models\//, ""),
      label: m.displayName ?? m.name ?? "",
      promptPrice: 0,
      completionPrice: 0,
      contextLength: m.inputTokenLimit ?? 0,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      supportedParameters: m.supportedGenerationMethods ?? [],
    }));
  }
}
