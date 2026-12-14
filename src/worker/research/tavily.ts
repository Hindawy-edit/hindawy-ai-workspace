import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { dedupeSources, type DedupedSource } from "./sources";
import { FIXTURE_SOURCE_URLS } from "../providers/mock";

export interface SearchInput {
  query: string;
  domains?: string[];
  recencyDays?: number;
  maxResults?: number;
}

export interface SearchOutput {
  provider: "tavily" | "fixture";
  results: DedupedSource[];
  credits: number;
  note: string;
}

const FIXTURE_TITLES = [
  "Awwwards - Website Awards",
  "Motionographer - Motion design inspiration",
  "Art of the Title",
  "Behance - Motion galleries",
];

/** Fixture search used only when PROVIDER_MODE is not live. Clearly labelled, never presented as live research. */
export function fixtureSearch(input: SearchInput): SearchOutput {
  const results = dedupeSources(
    FIXTURE_SOURCE_URLS.map((url, i) => ({
      url,
      title: FIXTURE_TITLES[i],
      snippet: "Fixture result for: " + input.query.slice(0, 120) + ". No network call was made.",
      provider: "fixture",
    })),
  );
  return {
    provider: "fixture",
    results,
    credits: 0,
    note: "Fixture research: these entries exist only so the pipeline can run offline. They are not verified sources.",
  };
}

export async function tavilySearch(env: Env, input: SearchInput): Promise<SearchOutput> {
  if (!env.TAVILY_API_KEY) {
    throw ApiError.notConfigured("TAVILY_API_KEY", "Live web search needs TAVILY_API_KEY as a Worker secret.");
  }
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      api_key: env.TAVILY_API_KEY,
      query: input.query,
      search_depth: "basic",
      include_domains: input.domains?.length ? input.domains : undefined,
      days: input.recencyDays && input.recencyDays > 0 ? input.recencyDays : undefined,
      max_results: Math.min(input.maxResults ?? 6, 10),
      include_answer: false,
      include_raw_content: false,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new ApiError(
      "research_failed",
      "Tavily search failed with HTTP " + res.status + ": " + detail.slice(0, 200),
      res.status === 429 ? 429 : 502,
      res.status === 429 || res.status >= 500,
    );
  }
  const json = (await res.json()) as { results?: { url: string; title?: string; content?: string }[] };
  const results = dedupeSources(
    (json.results ?? []).map((r) => ({ url: r.url, title: r.title ?? "", snippet: r.content ?? "", provider: "tavily" })),
  );
  return {
    provider: "tavily",
    results,
    credits: 1,
    note: "Tavily basic search consumes 1 credit per call.",
  };
}

export async function extractPage(env: Env, url: string): Promise<{ url: string; content: string }> {
  if (!env.TAVILY_API_KEY) {
    throw ApiError.notConfigured("TAVILY_API_KEY", "Page extraction needs TAVILY_API_KEY as a Worker secret.");
  }
  const res = await fetch("https://api.tavily.com/extract", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ api_key: env.TAVILY_API_KEY, urls: [url] }),
  });
  if (!res.ok) {
    throw new ApiError("extract_failed", "Tavily extract failed with HTTP " + res.status, 502, res.status >= 500);
  }
  const json = (await res.json()) as { results?: { url: string; raw_content?: string }[] };
  const first = json.results?.[0];
  return { url: first?.url ?? url, content: (first?.raw_content ?? "").slice(0, 8000) };
}
