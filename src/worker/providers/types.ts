export type ChatRole = "system" | "user" | "assistant";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: ChatRole;
  content: string | ContentPart[];
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  /** Aborted when the agent's timeout fires, so the provider request stops instead of running on. */
  signal?: AbortSignal;
  /** Agent slug is a routing hint used by the fixture provider and for logging only. */
  agentSlug?: string;
  /** Free-form structured context the fixture provider can react to. */
  fixture?: Record<string, unknown>;
}

export interface ChatUsage {
  prompt: number;
  completion: number;
  /**
   * The provider's usage object exactly as it arrived. Kept so cache reads, reasoning tokens and any
   * other field the gateway reports stay visible instead of being reduced to two numbers.
   */
  raw?: Record<string, unknown>;
}

export interface ChatResult {
  text: string;
  usage: ChatUsage;
  /** The gateway's own request id when it sent one, kept so a provider log can be matched to a row. */
  requestId?: string;
  finishReason: string;
  latencyMs: number;
  provider: string;
  model: string;
}

export interface RemoteModel {
  id: string;
  label: string;
  /** -1 means the provider publishes no per-token price; such a row must never be treated as free. */
  promptPrice: number;
  completionPrice: number;
  /** True only when the price came from a provider catalogue that actually states it. */
  pricingVerified?: boolean;
  contextLength: number;
  inputModalities: string[];
  outputModalities: string[];
  supportedParameters: string[];
}

export interface ProviderAdapter {
  id: string;
  chat(req: ChatRequest): Promise<ChatResult>;
  listModels(): Promise<RemoteModel[]>;
  isConfigured(): boolean;
  missingSecret?: string;
}

export class ProviderError extends Error {
  status: number;
  retriable: boolean;
  provider: string;
  constructor(provider: string, status: number, message: string, retriable = false) {
    super(message);
    this.provider = provider;
    this.status = status;
    this.retriable = retriable;
  }
}
