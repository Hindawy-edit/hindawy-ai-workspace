/**
 * Phase 4.2: attempt-level accounting.
 *
 * provider_attempts is the single source for provider usage totals: one row per provider attempt,
 * including the ones that failed. usage_ledger tracks reservations and quota settlement, and
 * agent_runs tracks logical agent execution; the three describe different things and must never be
 * added together to produce a token total.
 */
export interface AttemptAggregateRow {
  status: string;
  usage_source: string | null;
  n: number;
  prompt: number;
  completion: number;
}

export interface AttemptTotals {
  attempts: number;
  succeeded: number;
  failed: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  providerReportedAttempts: number;
  estimatedAttempts: number;
  unknownUsageAttempts: number;
  /**
   * The part of unknownUsageAttempts that carries token counts whose source was never recorded (rows
   * written before usage_source existed). Those tokens are in the totals above but are not measurements,
   * and a reader must be able to tell them apart from attempts that recorded no usage at all.
   */
  usageCountedWithoutSourceAttempts: number;
}

function sourceKind(source: string | null): "provider" | "estimated" | "unknown" {
  const value = (source ?? "").toLowerCase();
  if (value === "provider" || value === "gateway") return "provider";
  if (value === "estimated") return "estimated";
  return "unknown";
}

/**
 * Sums the grouped attempt rows. A row with no usage is counted as unknown, never as zero tokens
 * that looks like a real measurement.
 */
export function summarizeAttempts(rows: AttemptAggregateRow[]): AttemptTotals {
  const totals: AttemptTotals = {
    attempts: 0,
    succeeded: 0,
    failed: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    providerReportedAttempts: 0,
    estimatedAttempts: 0,
    unknownUsageAttempts: 0,
    usageCountedWithoutSourceAttempts: 0,
  };
  for (const row of rows) {
    const n = Number(row.n ?? 0);
    totals.attempts += n;
    if (row.status === "success") totals.succeeded += n;
    else totals.failed += n;
    totals.promptTokens += Number(row.prompt ?? 0);
    totals.completionTokens += Number(row.completion ?? 0);
    const kind = sourceKind(row.usage_source);
    if (kind === "provider") totals.providerReportedAttempts += n;
    else if (kind === "estimated") totals.estimatedAttempts += n;
    else {
      totals.unknownUsageAttempts += n;
      if (Number(row.prompt ?? 0) + Number(row.completion ?? 0) > 0) totals.usageCountedWithoutSourceAttempts += n;
    }
  }
  totals.totalTokens = totals.promptTokens + totals.completionTokens;
  return totals;
}

export const ACCOUNTING_NOTE =
  "provider_attempts is the source for provider usage totals. usage_ledger tracks quota reservations " +
  "and settlement, and agent_runs tracks logical agent execution; the three are different evidence " +
  "and are never added together.";
