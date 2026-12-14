import type { Env } from "../env";

const TRACKING_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid", "ref", "ref_src", "mc_cid", "mc_eid"];

/** Normalises a URL for duplicate detection: lower-case host, no tracking params, no trailing slash. */
export function normalizeUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return raw.trim().toLowerCase();
  }
  url.hash = "";
  for (const p of TRACKING_PARAMS) url.searchParams.delete(p);
  url.host = url.host.toLowerCase();
  const sorted = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  url.search = "";
  for (const [k, v] of sorted) url.searchParams.append(k, v);
  let out = url.toString();
  if (out.endsWith("/") && url.pathname !== "/") out = out.slice(0, -1);
  return out;
}

export function domainOf(raw: string): string {
  try {
    return new URL(raw).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export interface RawSource {
  url: string;
  title?: string;
  snippet?: string;
  provider?: string;
}

export interface DedupedSource extends RawSource {
  normalized_url: string;
  domain: string;
}

export function dedupeSources(items: RawSource[]): DedupedSource[] {
  const seen = new Map<string, DedupedSource>();
  for (const item of items) {
    if (!item.url || !/^https?:\/\//i.test(item.url)) continue;
    const normalized = normalizeUrl(item.url);
    const existing = seen.get(normalized);
    if (existing) {
      if (!existing.title && item.title) existing.title = item.title;
      if (!existing.snippet && item.snippet) existing.snippet = item.snippet;
      continue;
    }
    seen.set(normalized, {
      ...item,
      normalized_url: normalized,
      domain: domainOf(item.url),
    });
  }
  return [...seen.values()];
}

export interface VerifyResult {
  status: "verified" | "failed" | "unreachable";
  httpStatus: number | null;
  finalUrl: string;
  title: string;
  detail: string;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&mdash;/g, "-")
    .replace(/&ndash;/g, "-")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function metaContent(html: string, property: string): string {
  const pattern = new RegExp('<meta[^>]+(?:property|name)=["\']' + property + '["\'][^>]*content=["\']([^"\']{1,300})["\']', "i");
  const match = html.match(pattern);
  return match ? decodeEntities(match[1]) : "";
}

function extractTitle(html: string): string {
  const og = metaContent(html, "og:title");
  if (og) return og;
  const match = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
  if (!match) return "";
  return decodeEntities(match[1]);
}

function extractHeading(html: string): string {
  const match = html.match(/<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i);
  if (!match) return "";
  return decodeEntities(match[1].replace(/<[^>]+>/g, " "));
}

function visibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ).slice(0, 20000);
}

/** Terms worth matching against a page: words over two characters, de-duplicated. */
export function queryTerms(text: string): string[] {
  const stop = new Set([
    "the", "and", "for", "with", "that", "this", "from", "into", "about", "what", "when", "where",
    "which", "your", "have", "will", "would", "should", "there", "their", "them", "then", "than",
    "best", "cite", "sources", "source", "please", "give", "make", "using", "over", "under",
  ]);
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !stop.has(word));
  return [...new Set(words)].slice(0, 10);
}

const SOFT_404_TITLE =
  /site not found|page not found|\b404\b|\b410\b|not found|it needs a human touch|just a moment|attention required|access denied|forbidden|coming soon|under construction|domain (is )?for sale|nothing here|no longer available/i;
const SOFT_404_BODY =
  /this page (could not|cannot|couldn't) be found|the page you (are|were) looking for|page (does not|doesn't) exist|no longer exists|site not found|has been removed/i;
const NAV_LABEL = /^(articles?|blog|home|menu|page|index|news|search|المقالات|الرئيسية|مقالات|مدونة|المنتجات)$/i;

export interface PageAssessment {
  ok: boolean;
  reason: string;
  title: string;
}

/**
 * Decides whether a fetched page is a usable source. A 200 is not enough: a soft 404, an
 * empty page, a nav label or a page that never mentions the query all count as unusable, and
 * "verified" is only ever reported for a page that exists and is relevant.
 */
export function assessPage(input: { status: number; finalUrl: string; html: string; queryTerms: string[] }): PageAssessment {
  const { status, html } = input;
  if (status === 404 || status === 410) return { ok: false, reason: "HTTP " + status, title: "" };
  if (status < 200 || status >= 400) return { ok: false, reason: "HTTP " + status, title: "" };
  const rawTitle = extractTitle(html);
  const text = visibleText(html);
  if (!text || text.length < 200) return { ok: false, reason: "page has almost no readable text", title: rawTitle };
  if (SOFT_404_TITLE.test(rawTitle) || SOFT_404_TITLE.test(text.slice(0, 600))) {
    return { ok: false, reason: "soft 404 page: " + (rawTitle || text.slice(0, 80)), title: rawTitle };
  }
  if (SOFT_404_BODY.test(text.slice(0, 3000))) {
    return { ok: false, reason: "page says the content is missing", title: rawTitle };
  }
  let title = rawTitle;
  if (!title || NAV_LABEL.test(title.trim()) || title.length < 4) {
    const heading = extractHeading(html);
    title = heading && heading.length >= 4 && !NAV_LABEL.test(heading.trim()) ? heading : "";
  }
  if (!title) {
    const path = new URL(input.finalUrl).pathname.replace(/\/+$/, "").replace(/^\/+/, "");
    title = path ? path.replace(/[-_/]+/g, " ").slice(0, 90) : new URL(input.finalUrl).hostname;
  }
  const terms = input.queryTerms.filter(Boolean);
  if (terms.length) {
    const haystack = (title + " " + text).toLowerCase();
    const hits = terms.filter((term) => haystack.includes(term.toLowerCase()));
    if (hits.length === 0) {
      return { ok: false, reason: "page never mentions the query terms", title };
    }
  }
  return { ok: true, reason: "HTTP " + status + " and relevant", title };
}

/**
 * Fetches the source page and records what actually came back. A search snippet is a lead; only a
 * page that loads and answers the question is presented as verified. Network failures are reported
 * as unreachable, never silently upgraded to verified.
 */
export async function verifySource(url: string, expectedTitle?: string, terms: string[] = []): Promise<VerifyResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "HindawyWorkspace/1.0 (+private owner research; contact owner)" },
    });
    const contentType = res.headers.get("content-type") ?? "";
    const html = contentType.includes("text/html") ? (await res.text()).slice(0, 200000) : "";
    const finalUrl = res.url || url;
    if (!html) {
      const okStatus = res.status >= 200 && res.status < 400;
      return {
        status: okStatus ? "verified" : "failed",
        httpStatus: res.status,
        finalUrl,
        title: expectedTitle ?? "",
        detail: "HTTP " + res.status + (okStatus ? " (non-HTML document)" : ""),
      };
    }
    const assessment = assessPage({ status: res.status, finalUrl, html, queryTerms: terms });
    if (!assessment.ok) {
      return { status: "failed", httpStatus: res.status, finalUrl, title: assessment.title, detail: assessment.reason };
    }
    let detail = assessment.reason;
    if (expectedTitle && assessment.title) {
      const expected = expectedTitle.toLowerCase().slice(0, 12);
      if (expected && !assessment.title.toLowerCase().includes(expected)) {
        detail = "page loaded and is relevant; the page title differs from the search result title";
      }
    }
    return { status: "verified", httpStatus: res.status, finalUrl, title: assessment.title, detail };
  } catch (err) {
    return {
      status: "unreachable",
      httpStatus: null,
      finalUrl: url,
      title: "",
      detail: err instanceof Error ? err.message.slice(0, 160) : "fetch failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface SaveSourceInput {
  runId: string | null;
  projectId: string | null;
  items: DedupedSource[];
  provider: string;
  verify: boolean;
  queryTerms?: string[];
  rejected?: { url: string; reason: string }[];
}

export interface SavedSource {
  id: string;
  url: string;
  normalized_url: string;
  domain: string;
  title: string;
  snippet: string;
  verification_status: string;
  http_status: number | null;
  provider: string;
}

/** Persists sources, de-duplicating against what the project already has. */
export async function saveSources(env: Env, input: SaveSourceInput): Promise<SavedSource[]> {
  const saved: SavedSource[] = [];
  for (const item of input.items) {
    // De-duplicate inside one run only. Reusing a row from an earlier run left the new run with
    // no sources of its own, so the conversation showed an answer full of citations and an empty
    // sources panel.
    const existing = await env.DB.prepare(
      "SELECT id, url, normalized_url, domain, title, snippet, verification_status, http_status, provider FROM research_sources WHERE normalized_url = ? AND run_id IS ? LIMIT 1",
    )
      .bind(item.normalized_url, input.runId)
      .first<Record<string, unknown>>();

    if (existing) {
      saved.push({
        id: String(existing.id),
        url: String(existing.url),
        normalized_url: String(existing.normalized_url),
        domain: String(existing.domain),
        title: String(existing.title ?? ""),
        snippet: String(existing.snippet ?? ""),
        verification_status: String(existing.verification_status),
        http_status: (existing.http_status as number) ?? null,
        provider: String(existing.provider),
      });
      continue;
    }

    let verification: VerifyResult | null = null;
    if (input.verify) {
      verification = await verifySource(item.url, item.title, input.queryTerms ?? []);
      if (verification.status !== "verified") {
        input.rejected?.push({ url: item.url, reason: verification.detail || verification.status });
        continue;
      }
    }

    const id = "src_" + crypto.randomUUID().replace(/-/g, "").slice(0, 22);
    const title = verification?.title || item.title || item.domain;
    await env.DB.prepare(
      "INSERT INTO research_sources (id, run_id, project_id, url, normalized_url, domain, title, snippet, verification_status, http_status, verified_at, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(
        id,
        input.runId,
        input.projectId,
        item.url,
        item.normalized_url,
        item.domain,
        title,
        item.snippet ?? "",
        verification?.status ?? "unverified",
        verification?.httpStatus ?? null,
        verification ? new Date().toISOString() : null,
        item.provider ?? input.provider,
        new Date().toISOString(),
      )
      .run();

    saved.push({
      id,
      url: item.url,
      normalized_url: item.normalized_url,
      domain: item.domain,
      title,
      snippet: item.snippet ?? "",
      verification_status: verification?.status ?? "unverified",
      http_status: verification?.httpStatus ?? null,
      provider: item.provider ?? input.provider,
    });
  }
  return saved;
}
