import { describe, expect, it } from "vitest";
import { assessPage, queryTerms } from "../../src/worker/research/sources";
import { isModelUnavailable } from "../../src/worker/agents/call";

const page = (title: string, body: string) =>
  "<html><head><title>" + title + "</title></head><body><main><p>" + body + "</p></main></body></html>";

describe("retired free models", () => {
  it("treats a 404 or the provider's own words as a dead endpoint", () => {
    expect(isModelUnavailable(404, "OpenRouter 404: not found")).toBe(true);
    expect(
      isModelUnavailable(
        404,
        'OpenRouter 404: {"error":{"message":"This model is unavailable for free. The paid version is available now - use this slug instead: baidu/ernie-5.5-flash-preview","code":404}}',
      ),
    ).toBe(true);
    expect(isModelUnavailable(200, "This model is unavailable for free. The paid version is available now - use this slug instead")).toBe(true);
  });

  it("leaves transient failures alone", () => {
    expect(isModelUnavailable(500, "upstream overloaded")).toBe(false);
    expect(isModelUnavailable(429, "rate limited")).toBe(false);
    expect(isModelUnavailable(undefined, "reasoning but no content")).toBe(false);
  });
});

describe("source assessment", () => {
  const terms = ["motion", "design"];

  it("rejects a soft 404 served with HTTP 200", () => {
    const result = assessPage({ status: 200, finalUrl: "https://x.example/a", html: page("Site Not Found | Framer", "x".repeat(400)), queryTerms: terms });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("soft 404");
  });

  it("rejects a page that never mentions the query", () => {
    const result = assessPage({
      status: 200,
      finalUrl: "https://x.example/a",
      html: page("Kitchen recipes", "A long page about bread, flour, water and ovens. ".repeat(12)),
      queryTerms: terms,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("never mentions");
  });

  it("rejects a page with almost no text", () => {
    const result = assessPage({ status: 200, finalUrl: "https://x.example/a", html: page("Motion design", "hi"), queryTerms: terms });
    expect(result.ok).toBe(false);
  });

  it("rejects an HTTP 404", () => {
    expect(assessPage({ status: 404, finalUrl: "https://x.example/a", html: page("Motion design", "y".repeat(400)), queryTerms: terms }).ok).toBe(false);
  });

  it("accepts a relevant page and replaces a nav-label title", () => {
    const result = assessPage({
      status: 200,
      finalUrl: "https://studio.example/blog/motion-design",
      html: "<html><head><title>Articles</title></head><body><h1>Motion design for SaaS launch films</h1><p>" + "Motion design is the craft of ".repeat(20) + "</p></body></html>",
      queryTerms: terms,
    });
    expect(result.ok).toBe(true);
    expect(result.title).toBe("Motion design for SaaS launch films");
  });

  it("prefers og:title when the page title is generic", () => {
    const html =
      '<html><head><title>Home</title><meta property="og:title" content="Motion design principles"><meta name="x" content="y"></head><body><p>' +
      "motion design ".repeat(30) +
      "</p></body></html>";
    const result = assessPage({ status: 200, finalUrl: "https://studio.example/p", html, queryTerms: terms });
    expect(result.ok).toBe(true);
    expect(result.title).toBe("Motion design principles");
  });
});

describe("query terms", () => {
  it("keeps distinctive words and drops filler", () => {
    const terms = queryTerms("What are the key typographic rules for a Swiss-style poster grid? Cite sources.");
    expect(terms).toContain("typographic");
    expect(terms).toContain("swiss-style");
    expect(terms).not.toContain("the");
    expect(terms).not.toContain("sources");
  });
});
