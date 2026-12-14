import type { Env } from "./env";
import { ApiError } from "./lib/errors";
import { all, first, run } from "./db";
import { nowIso, prefixed } from "./lib/ids";

export interface ProviderLimit {
  /** null means the provider does not document a generic daily number: track only, do not block. */
  perDay: number | null;
  perMinute: number;
  note: string;
  /** Internal soft cap: ordinary calls stop here; the remainder is reserved for critical calls. */
  softPerDay?: number;
  /** Token budgets, for providers where tokens are the binding limit. */
  tokensPerMinute?: number;
  tokensPerDay?: number;
  /** Compute units (e.g. Cloudflare Neurons) per day. Tracked as units, never converted to requests. */
  unitsPerDay?: number;
  unitName?: string;
}

/**
 * Documented free-tier limits, re-checked at implementation time.
 * OpenRouter free variants: 20 requests/minute, 50 requests/day.
 * Gemini free quotas are model and project specific, so they are tracked but never hard-coded here.
 */
export const PROVIDER_LIMITS: Record<string, ProviderLimit> = {
  openrouter: {
    perDay: 50,
    perMinute: 20,
    note: "OpenRouter :free variants: 20 requests/minute and 50 requests/day, shared across all free variants. Failed attempts count.",
    softPerDay: 35,
  },
  groq: {
    perDay: 1000,
    perMinute: 30,
    softPerDay: 700,
    tokensPerMinute: 6000,
    tokensPerDay: 150000,
    note: "Groq free tier snapshot (2026-12-04): 30 RPM, 1000 RPD, 8000 TPM, 200000 TPD. Token caps bind first; internal caps 6000 TPM and 150000 TPD. Live account headers win.",
  },
  cloudflare: {
    perDay: null,
    perMinute: 20,
    unitsPerDay: 7500,
    unitName: "neurons",
    note: "Workers AI free allocation: 10000 Neurons/day shared. Internal soft cap 7500 Neurons (25% reserve). Tracked as Neurons, not requests.",
  },
  nvidia_nim_trial: {
    perDay: null,
    perMinute: 5,
    note: "NVIDIA NIM trial endpoints: development and evaluation only, no published universal limit, blocked in production mode.",
  },
  gemini: {
    perDay: null,
    perMinute: 10,
    note: "Gemini free quotas are model and project specific. Read them in AI Studio; this app tracks usage but does not assume a daily number.",
  },
  zai: {
    perDay: null,
    perMinute: 5,
    note: "Z.ai free GLM Flash models: the numeric allowance is not published, so it is tracked and never hard-coded. A live probe on 2026-12-06 confirmed image input works; Arabic OCR quality is recorded separately.",
  },
  bigmodel: {
    perDay: null,
    perMinute: 5,
    note: "BigModel free allowance is not published for this account. Tracked only; the endpoint stays unverified until a live image probe passes.",
  },
  qwencloud: {
    perDay: null,
    perMinute: 5,
    note: "QwenCloud free quota is granted per model in the Singapore console. The figure is read there; the app keeps a safety reserve and stops when it is low or unknown.",
  },
  deepinfra: {
    perDay: 0,
    perMinute: 0,
    note: "Paid partner route, locked by the zero-spend policy. No call is ever reserved.",
  },
  freemodel: {
    perDay: null,
    perMinute: 30,
    tokensPerMinute: 400000,
    note: "FreeModel free plan: 1,000,000 tokens per 30-day cycle across all endpoints, 30 requests/minute, 400K tokens/minute, 3 concurrent, ~128K prompt tokens per request. One shared account pool; the four models never have separate allowances. Live header on 2026-12-07 reported 60 requests/minute.",
  },
  tavily: {
    perDay: 33,
    perMinute: 5,
    note: "Tavily free plan: 1000 credits/month. Daily cap here is a self-imposed guard (about 33/day).",
  },
  mock: { perDay: 100000, perMinute: 1000, note: "Fixture provider: no external quota." },
};

/**
 * Phase 3.1: provider-wide quota pools.
 *
 * A pool belongs to the provider account, never to a model slug: every FreeModel variant draws on
 * the same 850,000-token cycle, and every OpenRouter :free variant draws on the same daily request
 * cap, so switching models never restores quota. Caps here are internal safety limits, not
 * provider-published numbers, and each one says so in its note.
 */
export type QuotaWindow = "minute" | "day" | "cycle" | "month";
export interface QuotaPool {
  metric: "requests" | "tokens" | "units";
  window: QuotaWindow;
  /** Ordinary work stops here; critical work may still use up to `cap`. */
  softCap?: number;
  /** Absolute internal stop. null means track only, never block. */
  cap: number | null;
  note: string;
}

export const PROVIDER_POOLS: Record<string, QuotaPool[]> = {
  freemodel: [
    { metric: "requests", window: "minute", cap: 30, note: "FreeModel free plan: 30 requests/minute on the shared account." },
    {
      metric: "tokens",
      window: "cycle",
      softCap: 722500,
      cap: 850000,
      note: "Internal safety cap of 850,000 tokens per 30-day cycle against the advertised 1,000,000 shared pool. Ordinary work stops at 85% (722,500); the rest is held for critical delivery. Application limit, not a provider quota.",
    },
  ],
  openrouter: [
    { metric: "requests", window: "minute", cap: 20, note: "OpenRouter :free variants: 20 requests/minute, shared by every free variant." },
    { metric: "requests", window: "day", softCap: 35, cap: 50, note: "Internal soft stop at 35 requests/day, hard stop at 50: the last 15 are held for critical work. All :free models share this account cap." },
  ],
  gemini: [
    { metric: "requests", window: "minute", cap: 10, note: "Gemini free quota is project and model specific; only the per-minute guard is hard-coded." },
    { metric: "requests", window: "day", cap: null, note: "Tracked, never blocked: the provider publishes no generic daily number for this project." },
  ],
  cloudflare: [
    { metric: "units", window: "day", cap: 7500, note: "Workers AI free allocation is 10,000 Neurons/day; the internal stop is 7,500 Neurons, tracked as Neurons and never estimated from tokens." },
  ],
  tavily: [
    { metric: "units", window: "day", cap: 33, note: "Self-imposed daily guard of 33 credits." },
    { metric: "units", window: "month", cap: 1000, note: "Free plan allows 1,000 credits per month; the daily guard alone could exceed it over a 31-day month, so both are enforced." },
  ],
  groq: [
    { metric: "requests", window: "minute", cap: 30, note: "Groq free tier: 30 requests/minute." },
    { metric: "requests", window: "day", softCap: 700, cap: 1000, note: "Groq free tier: 1,000 requests/day; ordinary work stops at 700." },
    { metric: "tokens", window: "minute", cap: 6000, note: "Internal token-per-minute cap below the documented 8,000." },
    { metric: "tokens", window: "day", cap: 150000, note: "Internal token-per-day cap below the documented 200,000." },
  ],
  zai: [{ metric: "requests", window: "minute", cap: 5, note: "Z.ai publishes no daily number for this account; only the per-minute guard applies." }],
  bigmodel: [{ metric: "requests", window: "minute", cap: 5, note: "BigModel publishes no daily number for this account; only the per-minute guard applies." }],
  qwencloud: [{ metric: "requests", window: "minute", cap: 5, note: "QwenCloud free quota is per model in the console; only the per-minute guard applies here." }],
  nvidia_nim_trial: [{ metric: "requests", window: "minute", cap: 5, note: "NVIDIA NIM trial endpoints: evaluation only, blocked in production." }],
  deepinfra: [{ metric: "requests", window: "day", cap: 0, note: "Paid partner route, locked by the zero-spend policy. No call is ever reserved." }],
  mock: [{ metric: "requests", window: "day", cap: 100000, note: "Fixture provider: no external quota." }],
};

/** Phase 3.5: the hard ceiling on provider attempts one run may make, failures included. */
export const MAX_ATTEMPTS_PER_RUN = 16;

/** Default token reservation when a caller has no estimate: conservative, never zero. */
export const DEFAULT_RESERVED_TOKENS = 2000;

const CYCLE_ANCHOR_MS = Date.UTC(2026, 0, 1);
const DAY_MS = 86_400_000;

/** The 30-day billing cycle a provider account is in, as a stable key. */
export function cycleKey(date = new Date()): string {
  const index = Math.floor((date.getTime() - CYCLE_ANCHOR_MS) / (30 * DAY_MS));
  return "cycle-" + new Date(CYCLE_ANCHOR_MS + index * 30 * DAY_MS).toISOString().slice(0, 10);
}

export function monthKey(date = new Date()): string {
  return date.toISOString().slice(0, 7);
}

/** The exact span a window key covers, so a new bucket can be seeded from the attempt history. */
export function windowBounds(window: QuotaWindow, date = new Date()): { start: string; end: string } {
  const day = 86_400_000;
  if (window === "minute") {
    const start = new Date(Math.floor(date.getTime() / 60_000) * 60_000);
    return { start: start.toISOString(), end: new Date(start.getTime() + 60_000).toISOString() };
  }
  if (window === "day") {
    const start = new Date(Math.floor(date.getTime() / day) * day);
    return { start: start.toISOString(), end: new Date(start.getTime() + day).toISOString() };
  }
  if (window === "month") {
    const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
    return { start: start.toISOString(), end: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString() };
  }
  const index = Math.floor((date.getTime() - CYCLE_ANCHOR_MS) / (30 * day));
  const start = CYCLE_ANCHOR_MS + index * 30 * day;
  return { start: new Date(start).toISOString(), end: new Date(start + 30 * day).toISOString() };
}

export function windowKeyFor(window: QuotaWindow, date = new Date()): string {
  if (window === "minute") return minuteKey(date);
  if (window === "day") return dayKey(date);
  if (window === "month") return monthKey(date);
  return cycleKey(date);
}

export interface ReservedPool {
  metric: QuotaPool["metric"];
  window: QuotaWindow;
  window_key: string;
  amount: number;
}

export interface ReserveOptions {
  /** Critical work may use the hard cap instead of the soft cap. */
  critical?: boolean;
  /** Tokens this call is expected to use (prompt estimate plus output allowance). */
  tokens?: number;
  /** Provider units (Neurons, search credits) this call is expected to use. */
  units?: number;
}

function capFor(pool: QuotaPool, critical: boolean): number | null {
  if (critical) return pool.cap ?? null;
  return pool.softCap ?? pool.cap ?? null;
}

/** One atomic reservation against one pool. changes = 0 means the cap would be exceeded. */
async function reserveBucket(
  env: Env,
  provider: string,
  pool: QuotaPool,
  amount: number,
  critical: boolean,
  now: Date,
): Promise<{ ok: boolean; windowKey: string; cap: number | null }> {
  const windowKey = windowKeyFor(pool.window, now);
  const cap = capFor(pool, critical);
  const created = await run(
    env.DB,
    `INSERT OR IGNORE INTO quota_buckets (provider, metric, window, window_key, used, reserved, cap, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
    provider,
    pool.metric,
    pool.window,
    windowKey,
    cap,
    nowIso(),
  );
  // A brand-new bucket must not start at zero while the account already has usage in this window:
  // that is how a pool reports 9% spent when it is really 91%.
  //
  // Requests are seeded from usage_ledger, because that is the reservation log the limiter itself
  // counts, and it covers the whole window. provider_attempts only starts when the attempt log
  // started, so seeding from it reported 5 OpenRouter requests on a day the ledger had already
  // recorded 38. Tokens are seeded from provider_attempts, the only table with per-call token usage.
  const createdChanges = (created as { meta?: { changes?: number } }).meta?.changes;
  if (createdChanges === 1) {
    const bounds = windowBounds(pool.window, now);
    if (pool.metric === "requests") {
      await run(
        env.DB,
        `UPDATE quota_buckets SET used = COALESCE((
           SELECT COUNT(*) FROM usage_ledger WHERE provider = ? AND reserved_at >= ? AND reserved_at < ?
         ), 0), updated_at = ?
         WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?`,
        provider,
        bounds.start,
        bounds.end,
        nowIso(),
        provider,
        pool.metric,
        pool.window,
        windowKey,
      );
    } else {
      await run(
        env.DB,
        `UPDATE quota_buckets SET used = COALESCE((
           SELECT COALESCE(SUM(tokens_prompt + tokens_completion), 0)
             FROM provider_attempts WHERE provider = ? AND created_at >= ? AND created_at < ?
         ), 0), updated_at = ?
         WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?`,
        provider,
        bounds.start,
        bounds.end,
        nowIso(),
        provider,
        pool.metric,
        pool.window,
        windowKey,
      );
    }
  }
  await run(
    env.DB,
    "UPDATE quota_buckets SET cap = ?, updated_at = ? WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?",
    cap,
    nowIso(),
    provider,
    pool.metric,
    pool.window,
    windowKey,
  );
  const result = await run(
    env.DB,
    `UPDATE quota_buckets SET reserved = reserved + ?, updated_at = ?
      WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?
        AND (cap IS NULL OR used + reserved + ? <= cap)`,
    amount,
    nowIso(),
    provider,
    pool.metric,
    pool.window,
    windowKey,
    amount,
  );
  const changes = (result as { meta?: { changes?: number } }).meta?.changes;
  // Real D1 always reports meta.changes; a test double may not, so only an explicit 0 rejects.
  if (typeof changes === "number" && changes === 0) return { ok: false, windowKey, cap };
  return { ok: true, windowKey, cap };
}

async function releasePools(env: Env, provider: string, pools: ReservedPool[]): Promise<void> {
  for (const pool of pools) {
    await run(
      env.DB,
      `UPDATE quota_buckets SET reserved = MAX(0, reserved - ?), updated_at = ?
        WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?`,
      pool.amount,
      nowIso(),
      provider,
      pool.metric,
      pool.window,
      pool.window_key,
    );
  }
}

export function dayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function minuteKey(date = new Date()): string {
  return date.toISOString().slice(0, 16);
}

export interface Reservation {
  id: string;
  provider: string;
  modelId: string;
}

export async function reserveCall(
  env: Env,
  provider: string,
  modelId: string,
  runId: string | null,
  opts: ReserveOptions = {},
): Promise<Reservation> {
  const limit = PROVIDER_LIMITS[provider];
  if (!limit) throw new ApiError("unknown_provider", `No quota policy for provider ${provider}`, 400);

  const now = new Date();
  const critical = Boolean(opts.critical);
  const reservedPools: ReservedPool[] = [];
  for (const pool of PROVIDER_POOLS[provider] ?? []) {
    const amount =
      pool.metric === "requests"
        ? 1
        : pool.metric === "tokens"
          ? Math.max(1, Math.round(opts.tokens ?? DEFAULT_RESERVED_TOKENS))
          : Math.max(1, Math.round(opts.units ?? 1));
    const attempt = await reserveBucket(env, provider, pool, amount, critical, now);
    if (!attempt.ok) {
      await releasePools(env, provider, reservedPools);
      const scope = pool.window === "cycle" ? "30-day cycle" : pool.window;
      throw ApiError.quota(
        `${provider} ${pool.metric} limit reached for this ${scope} (internal cap ${attempt.cap}). ` +
          "All models on that provider share this pool, so switching model does not restore it.",
        { provider, metric: pool.metric, window: pool.window, cap: attempt.cap },
      );
    }
    reservedPools.push({ metric: pool.metric, window: pool.window, window_key: attempt.windowKey, amount });
  }

  const id = prefixed("use");
  await run(
    env.DB,
    `INSERT INTO usage_ledger (id, provider, model_id, run_id, status, quota_metadata, day, minute, reserved_at)
     VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?, ?)`,
    id,
    provider,
    modelId,
    runId,
    JSON.stringify({ limitNote: limit.note, pools: reservedPools }),
    dayKey(now),
    minuteKey(now),
    nowIso(),
  );
  return { id, provider, modelId };
}

/**
 * Phase 3.5: take one of the run's provider-attempt slots, atomically.
 *
 * The slot is taken at the point where the attempt is reserved, so failed attempts, timeouts, route
 * switches and the delivery calls all count. A run that has spent its budget stops cleanly instead
 * of discovering the cap during planning and then overrunning it.
 */
export async function takeAttemptSlot(env: Env, runId: string, cap = MAX_ATTEMPTS_PER_RUN): Promise<number> {
  if (!runId) return 0;
  const result = await run(
    env.DB,
    "UPDATE workflow_runs SET provider_attempts = provider_attempts + 1 WHERE id = ? AND provider_attempts < ?",
    runId,
    cap,
  );
  const changes = (result as { meta?: { changes?: number } }).meta?.changes;
  if (typeof changes === "number" && changes === 0) {
    throw ApiError.quota(`This run has used all ${cap} of its provider attempts. No further provider request was made.`, { cap });
  }
  const row = await first<{ n: number }>(env.DB, "SELECT provider_attempts AS n FROM workflow_runs WHERE id = ?", runId);
  return Number(row?.n ?? 0);
}

export interface SettleInput {
  status: "success" | "failed" | "quota_error" | "blocked";
  httpStatus?: number | null;
  latencyMs?: number;
  tokensPrompt?: number;
  tokensCompletion?: number;
  retryCount?: number;
}

export async function settleCall(env: Env, reservationId: string, input: SettleInput): Promise<void> {
  const row = await first<{ provider: string; quota_metadata: string; settled_at: string | null }>(
    env.DB,
    "SELECT provider, quota_metadata, settled_at FROM usage_ledger WHERE id = ?",
    reservationId,
  );
  if (row?.settled_at) return; // settlement happens exactly once per reservation

  const result = await run(
    env.DB,
    `UPDATE usage_ledger SET status = ?, http_status = ?, latency_ms = ?, tokens_prompt = ?, tokens_completion = ?,
       retry_count = ?, settled_at = ? WHERE id = ? AND settled_at IS NULL`,
    input.status,
    input.httpStatus ?? null,
    input.latencyMs ?? 0,
    input.tokensPrompt ?? 0,
    input.tokensCompletion ?? 0,
    input.retryCount ?? 0,
    nowIso(),
    reservationId,
  );
  const changes = (result as { meta?: { changes?: number } }).meta?.changes;
  if (typeof changes === "number" && changes === 0) return;

  if (!row?.quota_metadata) return;
  let pools: ReservedPool[] = [];
  try {
    const parsed = JSON.parse(row.quota_metadata) as { pools?: ReservedPool[] };
    pools = Array.isArray(parsed.pools) ? parsed.pools : [];
  } catch {
    return;
  }
  const actualTokens = (input.tokensPrompt ?? 0) + (input.tokensCompletion ?? 0);
  for (const pool of pools) {
    // Tokens settle to what the provider reported; every other metric settles to what was reserved.
    const actual = pool.metric === "tokens" ? (actualTokens > 0 ? actualTokens : pool.amount) : pool.amount;
    await run(
      env.DB,
      `UPDATE quota_buckets SET reserved = MAX(0, reserved - ?), used = used + ?, updated_at = ?
        WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?`,
      pool.amount,
      actual,
      nowIso(),
      row.provider,
      pool.metric,
      pool.window,
      pool.window_key,
    );
  }
}

/**
 * Phase 3.4: remember a provider-wide quota exhaustion for the window it applies to.
 *
 * A quota error is account-wide: every model on that provider is spent until the window resets, so
 * it is recorded against the provider and consulted before routing, instead of being rediscovered
 * one failing call at a time.
 */
/**
 * Phase 5.2: release reservations a crashed worker left behind.
 *
 * settleCall is the only other path that frees a hold, and it runs inside the process that made the
 * call. If that process dies between reserving and settling, the hold stays forever and the pool
 * slowly shrinks. A reservation older than the grace period can never settle, so it is marked
 * abandoned and its hold is released without being added to `used`.
 */
export async function releaseStaleReservations(
  env: Env,
  options: { olderThanMs?: number; now?: Date; limit?: number } = {},
): Promise<{ released: number; ids: string[] }> {
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - (options.olderThanMs ?? 15 * 60_000)).toISOString();
  const rows = await all<{ id: string; provider: string; quota_metadata: string }>(
    env.DB,
    `SELECT id, provider, quota_metadata FROM usage_ledger
      WHERE settled_at IS NULL AND status = 'reserved' AND reserved_at < ?
      ORDER BY reserved_at ASC LIMIT ?`,
    cutoff,
    options.limit ?? 100,
  );
  const ids: string[] = [];
  for (const row of rows) {
    const claimed = await run(
      env.DB,
      "UPDATE usage_ledger SET status = 'abandoned', settled_at = ? WHERE id = ? AND settled_at IS NULL",
      nowIso(),
      row.id,
    );
    const changes = (claimed as { meta?: { changes?: number } }).meta?.changes;
    if (typeof changes === "number" && changes === 0) continue;
    ids.push(row.id);
    let pools: ReservedPool[] = [];
    try {
      const parsed = JSON.parse(row.quota_metadata) as { pools?: ReservedPool[] };
      pools = Array.isArray(parsed.pools) ? parsed.pools : [];
    } catch {
      pools = [];
    }
    for (const pool of pools) {
      await run(
        env.DB,
        `UPDATE quota_buckets SET reserved = MAX(0, reserved - ?), updated_at = ?
          WHERE provider = ? AND metric = ? AND window = ? AND window_key = ?`,
        pool.amount,
        nowIso(),
        row.provider,
        pool.metric,
        pool.window,
        pool.window_key,
      );
    }
  }
  return { released: ids.length, ids };
}

export async function blockProvider(env: Env, provider: string, window: QuotaWindow, reason: string): Promise<void> {
  const now = new Date();
  await run(
    env.DB,
    `INSERT INTO provider_quota_blocks (provider, window, window_key, reason, blocked_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(provider, window, window_key) DO UPDATE SET reason = excluded.reason, blocked_at = excluded.blocked_at`,
    provider,
    window,
    windowKeyFor(window, now),
    reason.slice(0, 300),
    nowIso(),
  );
}

/** Providers blocked for the current day or 30-day cycle. */
export async function blockedProviders(env: Env, now = new Date()): Promise<Map<string, string>> {
  const rows = await all<{ provider: string; reason: string }>(
    env.DB,
    `SELECT provider, reason FROM provider_quota_blocks
      WHERE (window = 'day' AND window_key = ?) OR (window = 'cycle' AND window_key = ?) OR (window = 'month' AND window_key = ?)`,
    dayKey(now),
    cycleKey(now),
    monthKey(now),
  );
  return new Map(rows.map((row) => [row.provider, row.reason]));
}

export interface ProviderUsage {
  provider: string;
  usedToday: number;
  perDay: number | null;
  /** The cap the router actually enforces: the internal soft cap when one is set. */
  effectivePerDay: number | null;
  perMinuteLimit: number;
  usedThisMinute: number;
  remainingToday: number | null;
  note: string;
}

export async function usageSnapshot(env: Env): Promise<ProviderUsage[]> {
  const today = dayKey();
  const minute = minuteKey();
  const rows = await all<{ provider: string; c: number }>(
    env.DB,
    "SELECT provider, COUNT(*) AS c FROM usage_ledger WHERE day = ? GROUP BY provider",
    today,
  );
  const minuteRows = await all<{ provider: string; c: number }>(
    env.DB,
    "SELECT provider, COUNT(*) AS c FROM usage_ledger WHERE minute = ? GROUP BY provider",
    minute,
  );
  return Object.entries(PROVIDER_LIMITS).map(([provider, limit]) => {
    const usedToday = rows.find((r) => r.provider === provider)?.c ?? 0;
    // The router must see the same cap the reserve step enforces. Reporting the hard daily
    // limit here let routing keep choosing OpenRouter after the soft cap was reached, so the
    // call failed on reservation instead of failing over to another free provider.
    const effectivePerDay = limit.softPerDay ?? limit.perDay;
    return {
      provider,
      usedToday,
      perDay: limit.perDay,
      effectivePerDay,
      perMinuteLimit: limit.perMinute,
      usedThisMinute: minuteRows.find((r) => r.provider === provider)?.c ?? 0,
      remainingToday: effectivePerDay === null ? null : Math.max(0, effectivePerDay - usedToday),
      note: limit.note,
    };
  });
}

export async function recentUsage(env: Env, limit = 50) {
  return all(
    env.DB,
    `SELECT id, provider, model_id, run_id, status, http_status, retry_count, latency_ms, tokens_prompt, tokens_completion, reserved_at
     FROM usage_ledger ORDER BY reserved_at DESC LIMIT ?`,
    limit,
  );
}


export interface ProviderCapacity {
  provider: string;
  exhausted: boolean;
  remainingToday: number | null;
  effectivePerDay: number | null;
  usedToday: number;
}

/**
 * Capacity as the router must see it, before a call is attempted. An exhausted provider is skipped
 * rather than tried and failed, so one spent free account no longer ends a run.
 */
export async function providerCapacity(env: Env): Promise<Map<string, ProviderCapacity>> {
  const snapshot = await usageSnapshot(env);
  const blocked = await blockedProviders(env);
  const out = new Map<string, ProviderCapacity>();
  for (const row of snapshot) {
    const blockedReason = blocked.get(row.provider);
    out.set(row.provider, {
      provider: row.provider,
      // A confirmed account-wide quota error blocks the provider for its window even when the
      // local counter still looks fine: the provider's own answer outranks our estimate.
      exhausted: Boolean(blockedReason) || (row.remainingToday !== null && row.remainingToday <= 0),
      remainingToday: row.remainingToday,
      effectivePerDay: row.effectivePerDay,
      usedToday: row.usedToday,
    });
  }
  return out;
}
