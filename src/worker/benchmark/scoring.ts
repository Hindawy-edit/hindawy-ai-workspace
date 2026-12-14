/**
 * Deterministic benchmark scoring (sixth change order, section 8).
 *
 * Every case carries machine-checkable checks, so the same output always scores the same way and
 * nothing depends on a model judging another model. A dimension with no check is reported as not
 * measured rather than given a number.
 */

export type Dimension =
  | "correctness"
  | "completeness"
  | "instruction_adherence"
  | "groundedness"
  | "modality_quality"
  | "structured_output"
  | "latency"
  | "availability"
  | "quota_efficiency";

export const CASE_DIMENSIONS: Dimension[] = [
  "correctness",
  "completeness",
  "instruction_adherence",
  "groundedness",
  "modality_quality",
  "structured_output",
];

/** Dimensions the runner measures from the run itself rather than from a case check. */
export const RUN_DIMENSIONS: Dimension[] = ["latency", "availability", "quota_efficiency"];

/** Dimensions the scorecard shows as not measured: nothing here produces honest evidence yet. */
export const UNMEASURED_DIMENSIONS = ["tool_use", "cost_per_task"];

export const DIMENSION_LABELS: Record<string, string> = {
  correctness: "Task correctness",
  completeness: "Completeness",
  instruction_adherence: "Instruction adherence",
  groundedness: "Groundedness",
  modality_quality: "Modality quality",
  structured_output: "Structured output",
  latency: "Latency",
  availability: "Availability",
  quota_efficiency: "Quota efficiency",
  tool_use: "Tool use",
  cost_per_task: "Cost per task",
};

export type CheckType =
  | "contains_all"
  | "contains_any"
  | "excludes"
  | "max_words"
  | "min_words"
  | "one_line"
  | "bullets"
  | "citations"
  | "json_object"
  | "json_array"
  | "arabic_ratio"
  | "latin_only"
  | "appears_in_order";

export interface Check {
  dimension: Dimension;
  type: CheckType;
  values?: string[];
  keys?: string[];
  value?: number;
  min?: number;
}

export interface CheckResult {
  dimension: string;
  type: string;
  passed: boolean;
  detail: string;
}

export interface DimensionScore {
  passed: number;
  total: number;
  score: number;
}

export type DimensionScores = Record<string, DimensionScore>;

const URL_PATTERN = /https?:\/\/[^\s<>")\]]+/g;

function words(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function stripFences(text: string): string {
  return text.replace(/```(?:json)?/gi, "").trim();
}

function tryJson(text: string): unknown {
  const body = stripFences(text);
  const candidates = [body];
  const firstBrace = body.search(/[[{]/);
  const lastBrace = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(body.slice(firstBrace, lastBrace + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      continue;
    }
  }
  return undefined;
}

function arabicRatio(text: string): number {
  const arabic = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  const total = arabic + latin;
  return total === 0 ? 0 : arabic / total;
}

function bulletCount(text: string): number {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^([-*•]|\d+[.)])\s+/.test(line)).length;
}

export function runCheck(output: string, check: Check): CheckResult {
  const text = output ?? "";
  const lower = text.toLowerCase();
  const fail = (detail: string): CheckResult => ({ dimension: check.dimension, type: check.type, passed: false, detail });
  const pass = (detail: string): CheckResult => ({ dimension: check.dimension, type: check.type, passed: true, detail });

  switch (check.type) {
    case "contains_all": {
      const missing = (check.values ?? []).filter((v) => !lower.includes(v.toLowerCase()));
      return missing.length ? fail("missing: " + missing.join(", ")) : pass("all present");
    }
    case "appears_in_order": {
      const values = check.values ?? [];
      let cursor = -1;
      const broken: string[] = [];
      for (const value of values) {
        const index = lower.indexOf(value.toLowerCase(), cursor + 1);
        if (index < 0) broken.push(value);
        else cursor = index;
      }
      return broken.length ? fail("out of order or missing: " + broken.join(", ")) : pass("in order");
    }
    case "contains_any": {
      const hit = (check.values ?? []).find((v) => lower.includes(v.toLowerCase()));
      return hit ? pass("found: " + hit) : fail("none of: " + (check.values ?? []).join(", "));
    }
    case "excludes": {
      const hit = (check.values ?? []).find((v) => lower.includes(v.toLowerCase()));
      return hit ? fail("forbidden text present: " + hit) : pass("none present");
    }
    case "max_words": {
      const count = words(text).length;
      return count <= (check.value ?? 0) ? pass(count + " words") : fail(count + " words, limit " + check.value);
    }
    case "min_words": {
      const count = words(text).length;
      return count >= (check.value ?? 0) ? pass(count + " words") : fail(count + " words, minimum " + check.value);
    }
    case "one_line": {
      const lines = text.trim().split(/\r?\n/).filter((l) => l.trim().length > 0);
      return lines.length <= 1 ? pass("one line") : fail(lines.length + " lines");
    }
    case "bullets": {
      const count = bulletCount(text);
      return count >= (check.min ?? 1) ? pass(count + " bullets") : fail(count + " bullets, minimum " + check.min);
    }
    case "citations": {
      const urls = new Set(text.match(URL_PATTERN) ?? []);
      return urls.size >= (check.min ?? 1) ? pass(urls.size + " urls") : fail(urls.size + " urls, minimum " + check.min);
    }
    case "json_object": {
      const parsed = tryJson(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("not a JSON object");
      const missing = (check.keys ?? []).filter((k) => !(k in (parsed as Record<string, unknown>)));
      return missing.length ? fail("missing keys: " + missing.join(", ")) : pass("valid object");
    }
    case "json_array": {
      const parsed = tryJson(text);
      if (!Array.isArray(parsed)) return fail("not a JSON array");
      return parsed.length >= (check.min ?? 1) ? pass(parsed.length + " items") : fail(parsed.length + " items");
    }
    case "arabic_ratio": {
      const ratio = arabicRatio(text);
      return ratio >= (check.min ?? 0.5) ? pass("arabic ratio " + ratio.toFixed(2)) : fail("arabic ratio " + ratio.toFixed(2));
    }
    case "latin_only": {
      return /[\u0600-\u06FF]/.test(text) ? fail("contains Arabic script") : pass("no Arabic script");
    }
    default:
      return fail("unknown check type");
  }
}

export function parseChecks(raw: unknown): Check[] {
  if (Array.isArray(raw)) return raw as Check[];
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as Check[]) : [];
  } catch {
    return [];
  }
}

/** A case passes only when every check passes; per-dimension tallies are kept for the scorecard. */
export function scoreCase(output: string, checks: Check[]): { passed: boolean; details: CheckResult[]; dimensions: DimensionScores } {
  const details = checks.map((check) => runCheck(output, check));
  const dimensions: DimensionScores = {};
  for (const result of details) {
    const bucket = dimensions[result.dimension] ?? { passed: 0, total: 0, score: 0 };
    bucket.total += 1;
    if (result.passed) bucket.passed += 1;
    bucket.score = bucket.total === 0 ? 0 : Math.round((bucket.passed / bucket.total) * 1000) / 10;
    dimensions[result.dimension] = bucket;
  }
  return { passed: details.length > 0 && details.every((d) => d.passed), details, dimensions };
}

export function mergeDimensionScores(target: DimensionScores, add: DimensionScores): DimensionScores {
  for (const [dimension, bucket] of Object.entries(add)) {
    const current = target[dimension] ?? { passed: 0, total: 0, score: 0 };
    current.passed += bucket.passed;
    current.total += bucket.total;
    current.score = current.total === 0 ? 0 : Math.round((current.passed / current.total) * 1000) / 10;
    target[dimension] = current;
  }
  return target;
}

export function parseWeights(raw: unknown): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const weight = Number(value);
      if (Number.isFinite(weight) && weight > 0) out[key] = weight;
    }
    return out;
  } catch {
    return {};
  }
}

/** Weighted 0-100 score over the dimensions that were actually measured. */
export function weightedScore(scores: DimensionScores, weights: Record<string, number>): number | null {
  let weighted = 0;
  let total = 0;
  for (const [dimension, bucket] of Object.entries(scores)) {
    const weight = weights[dimension];
    if (!weight || bucket.total === 0) continue;
    weighted += bucket.score * weight;
    total += weight;
  }
  if (total === 0) return null;
  return Math.round((weighted / total) * 10) / 10;
}

/** Latency score: a documented, fixed mapping so two runs are comparable. */
export function latencyScore(medianLatencyMs: number | null): number | null {
  if (medianLatencyMs === null || medianLatencyMs <= 0) return null;
  if (medianLatencyMs <= 2000) return 100;
  if (medianLatencyMs <= 5000) return 80;
  if (medianLatencyMs <= 10000) return 60;
  if (medianLatencyMs <= 20000) return 35;
  return 10;
}

/** Quota efficiency: fewer completion tokens per scored case is better on a free tier. */
export function quotaEfficiencyScore(tokensPerScoredCase: number | null): number | null {
  if (tokensPerScoredCase === null || tokensPerScoredCase <= 0) return null;
  if (tokensPerScoredCase <= 800) return 100;
  if (tokensPerScoredCase <= 2000) return 80;
  if (tokensPerScoredCase <= 4000) return 60;
  return 35;
}

export function median(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 0 ? Math.round((clean[mid - 1] + clean[mid]) / 2) : clean[mid];
}

export type Recommendation = "KEEP" | "PROMOTE" | "KEEP AS FALLBACK" | "REJECT" | "NEEDS MORE TESTS";

export interface RecommendationInput {
  status: string;
  scoredCases: number;
  minCases: number;
  recommendedCases: number;
  availability: number | null;
  weighted: number | null;
  incumbentWeighted: number | null;
  incumbentName?: string | null;
}

export interface RecommendationResult {
  code: Recommendation;
  reason: string;
}

/**
 * Promotion rules from the order, in a fixed order of checks. A pilot run can recommend KEEP,
 * REJECT or KEEP AS FALLBACK, but never PROMOTE: promotion needs the recommended case count and
 * an explicit owner approval, which this function cannot give.
 */
export function recommend(input: RecommendationInput): RecommendationResult {
  if (input.status !== "complete") return { code: "NEEDS MORE TESTS", reason: "The run has not finished, so it has no score." };
  if (input.scoredCases < input.minCases) {
    return {
      code: "NEEDS MORE TESTS",
      reason: "Only " + input.scoredCases + " of the " + input.minCases + " minimum cases produced a score.",
    };
  }
  if (input.weighted === null) return { code: "NEEDS MORE TESTS", reason: "No dimension was measured, so there is nothing to weigh." };
  if (input.availability !== null && input.availability < 80) {
    return { code: "REJECT", reason: "Availability was " + input.availability + "%, below the 80% floor." };
  }
  if (input.weighted < 55) {
    return { code: "REJECT", reason: "Weighted score " + input.weighted + " is below the 55 pass mark." };
  }
  const pilot = input.scoredCases < input.recommendedCases ? " Pilot size: " + input.scoredCases + " of " + input.recommendedCases + " recommended cases." : "";
  if (input.incumbentWeighted === null) {
    return {
      code: "KEEP AS FALLBACK",
      reason: "No scored incumbent exists for this suite, so this is a candidate only." + pilot,
    };
  }
  const delta = Math.round((input.weighted - input.incumbentWeighted) * 10) / 10;
  const incumbent = input.incumbentName ? input.incumbentName : "the current model";
  if (delta >= 5) {
    if (input.scoredCases < input.recommendedCases || (input.availability !== null && input.availability < 95)) {
      return {
        code: "KEEP AS FALLBACK",
        reason:
          "Scored " + delta + " points above " + incumbent + ", but promotion needs the full " + input.recommendedCases +
          " cases and 95% availability." + pilot,
      };
    }
    return { code: "PROMOTE", reason: "Scored " + delta + " points above " + incumbent + ". Owner approval is still required." };
  }
  if (delta <= -5) {
    return { code: "KEEP", reason: "Scored " + Math.abs(delta) + " points below " + incumbent + "; keep the incumbent." + pilot };
  }
  return { code: "KEEP AS FALLBACK", reason: "Within 5 points of " + incumbent + "; useful as a fallback, not a replacement." + pilot };
}
