import type { Env } from "../env";
import { fixtureSearch, tavilySearch, extractPage, type SearchInput, type SearchOutput } from "./tavily";
import { verifySource, type VerifyResult } from "./sources";
import { isMockMode } from "../providers";

/**
 * ResearchToolRegistry: typed research tools available to agents. Read-only tools are
 * automatic; nothing here mutates an external account.
 */
export interface ResearchTools {
  web_search(input: SearchInput): Promise<SearchOutput>;
  image_search(input: SearchInput): Promise<SearchOutput>;
  extract_page(url: string): Promise<{ url: string; content: string }>;
  verify_source(url: string, expectedTitle?: string): Promise<VerifyResult>;
  find_projects(input: SearchInput): Promise<SearchOutput>;
  find_studios(input: SearchInput): Promise<SearchOutput>;
  find_motion_examples(input: SearchInput): Promise<SearchOutput>;
  capture_page(url: string): Promise<{ url: string; available: boolean; note: string }>;
}

const DESIGN_DOMAINS = ["behance.net", "dribbble.com", "awwwards.com", "motionographer.com", "artofthetitle.com", "stashmedia.tv"];
const MOTION_DOMAINS = ["motionographer.com", "artofthetitle.com", "stashmedia.tv", "behance.net"];

export function createResearchTools(env: Env): ResearchTools {
  const search = async (input: SearchInput): Promise<SearchOutput> => {
    if (isMockMode(env)) return fixtureSearch(input);
    return tavilySearch(env, input);
  };

  return {
    web_search: search,
    image_search: (input) =>
      search({ ...input, domains: input.domains?.length ? input.domains : DESIGN_DOMAINS, query: input.query + " visual reference" }),
    find_projects: (input) =>
      search({ ...input, domains: input.domains?.length ? input.domains : DESIGN_DOMAINS, query: input.query + " project case study" }),
    find_studios: (input) => search({ ...input, query: input.query + " design studio portfolio" }),
    find_motion_examples: (input) =>
      search({ ...input, domains: input.domains?.length ? input.domains : MOTION_DOMAINS, query: input.query + " motion design film" }),
    extract_page: async (url) => {
      if (isMockMode(env)) {
        return { url, content: "Fixture extract: no network call was made in mock mode." };
      }
      return extractPage(env, url);
    },
    verify_source: async (url, expectedTitle) => {
      if (isMockMode(env)) {
        return {
          status: "unreachable",
          httpStatus: null,
          finalUrl: url,
          title: expectedTitle ?? "",
          detail: "Verification skipped: fixture provider mode, no network call.",
        };
      }
      return verifySource(url, expectedTitle);
    },
    capture_page: async (url) => ({
      url,
      available: false,
      note: "Browser Rendering capture is not enabled in this build (optional, 10 browser minutes/day free).",
    }),
  };
}
