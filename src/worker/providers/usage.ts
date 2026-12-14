/**
 * One provider call's usage, normalized.
 *
 * Two rules make this trustworthy: a number the provider did not report stays null, never zero, and
 * the raw object is kept untouched beside the normalized values. A provider that reports a total but
 * no breakdown keeps its total and is marked "total_only"; a body that carries usage-shaped keys we
 * do not recognize is marked "malformed" instead of being silently read as zero.
 *
 * Two shapes are read: the OpenAI-compatible one, because that is what the gateway in use actually
 * returns (verified against four live calls), and Gemini's own usageMetadata, because the Gemini
 * adapter hands that object through untouched. Reading the Gemini keys is not a guess about naming:
 * that provider documents promptTokenCount and candidatesTokenCount, and the adapter already maps
 * them onto the same two numbers for the ledger. Other vendor fields such as input_tokens are still
 * not mapped onto prompt_tokens, because there two differently named fields could mean different
 * things.
 */
export type UsageBreakdown = "complete" | "total_only" | "missing" | "malformed";

export interface NormalizedUsage {
  /** Prompt/input tokens, or null when the provider did not report them. */
  prompt: number | null;
  /** Completion/output tokens, or null when the provider did not report them. */
  completion: number | null;
  /** The provider's own total, when it sent one. */
  total: number | null;
  /** Cached input tokens, when the provider exposes them. Never added to prompt. */
  cacheRead: number | null;
  /** Cache creation tokens, when the provider exposes them. Never added to prompt. */
  cacheCreation: number | null;
  breakdown: UsageBreakdown;
  /** provider = the provider reported these numbers; none = nothing usable was reported. */
  source: "provider" | "none";
}

const EMPTY: NormalizedUsage = {
  prompt: null,
  completion: null,
  total: null,
  cacheRead: null,
  cacheCreation: null,
  breakdown: "missing",
  source: "none",
};

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function normalizeUsage(raw: unknown): NormalizedUsage {
  if (raw === null || raw === undefined) return { ...EMPTY };
  const usage = object(raw);
  if (!usage) return { ...EMPTY, breakdown: "malformed" };

  const prompt = count(usage.prompt_tokens) ?? count(usage.promptTokenCount);
  const completion = count(usage.completion_tokens) ?? count(usage.candidatesTokenCount);
  const total = count(usage.total_tokens) ?? count(usage.totalTokenCount);
  const details = object(usage.prompt_tokens_details);
  const cacheRead =
    count(details?.cached_tokens) ?? count(usage.cache_read_input_tokens) ?? count(usage.cachedContentTokenCount);
  const cacheCreation = count(usage.cache_creation_input_tokens) ?? count(usage.cache_creation);

  if (prompt === null && completion === null && total === null) {
    // Usage-shaped keys we cannot read, or no usage at all in an object: never report this as zero.
    return { ...EMPTY, cacheRead, cacheCreation, breakdown: "malformed" };
  }

  const breakdown: UsageBreakdown = prompt !== null && completion !== null ? "complete" : "total_only";
  return { prompt, completion, total, cacheRead, cacheCreation, breakdown, source: "provider" };
}

/**
 * The usage an attempt row should carry, from what an adapter returned.
 *
 * The raw object wins when it is readable. When it is not, the adapter's own two numbers are the
 * provider's answer and must not be thrown away for a zero: before this, a Gemini call whose raw
 * object used Gemini's field names was recorded as tokens 0 / 0 and labelled estimated, while the
 * real 119/29 sat unread in the same row. When neither source has a number, this returns undefined
 * so the row is labelled as having no usage at all instead of claiming an estimate of zero.
 */
export function attemptUsageFrom(adapterUsage: {
  prompt?: number;
  completion?: number;
  raw?: unknown;
}): NormalizedUsage | undefined {
  const fromRaw = normalizeUsage(adapterUsage.raw);
  if (fromRaw.source === "provider") return fromRaw;
  const prompt = count(adapterUsage.prompt);
  const completion = count(adapterUsage.completion);
  // Adapters default a missing count to 0, so a non-zero number is the evidence that the provider
  // answered with one at all.
  if (prompt || completion) {
    return {
      prompt,
      completion,
      total: null,
      cacheRead: null,
      cacheCreation: null,
      breakdown: prompt !== null && completion !== null ? "complete" : "total_only",
      source: "provider",
    };
  }
  // A raw object we could not read is still evidence that something was reported: keep the malformed
  // mark rather than reporting the call as having no usage.
  return adapterUsage.raw ? fromRaw : undefined;
}
