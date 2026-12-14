import { describe, expect, it } from "vitest";
import { dedupeSources, domainOf, normalizeUrl } from "../../src/worker/research/sources";
import { FIXTURE_SOURCE_URLS } from "../../src/worker/providers/mock";

describe("normalizeUrl", () => {
  it("removes tracking parameters and the fragment", () => {
    expect(normalizeUrl("https://example.com/work?utm_source=x&utm_medium=y&id=7#top")).toBe(
      "https://example.com/work?id=7",
    );
  });

  it("lowercases the host but keeps the path case", () => {
    expect(normalizeUrl("https://Example.COM/CaseSensitive/Path")).toBe("https://example.com/CaseSensitive/Path");
  });

  it("drops a trailing slash on a path", () => {
    expect(normalizeUrl("https://example.com/work/")).toBe("https://example.com/work");
    expect(normalizeUrl("https://example.com/")).toBe("https://example.com/");
  });

  it("sorts query parameters so order does not create duplicates", () => {
    expect(normalizeUrl("https://example.com/a?b=2&a=1")).toBe(normalizeUrl("https://example.com/a?a=1&b=2"));
  });

  it("returns a lowercased string for input that is not a URL", () => {
    expect(normalizeUrl("  Not A URL ")).toBe("not a url");
  });
});

describe("domainOf", () => {
  it("strips the www prefix", () => {
    expect(domainOf("https://www.awwwards.com/websites/")).toBe("awwwards.com");
  });

  it("returns an empty string for invalid input", () => {
    expect(domainOf("nonsense")).toBe("");
  });
});

describe("dedupeSources", () => {
  it("keeps one row per normalized url", () => {
    const result = dedupeSources([
      { url: "https://example.com/work?utm_source=a", title: "Work" },
      { url: "https://example.com/work#section" },
      { url: "https://example.com/other" },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0].normalized_url).toBe("https://example.com/work");
    expect(result[0].domain).toBe("example.com");
  });

  it("fills a missing title from a later duplicate", () => {
    const result = dedupeSources([{ url: "https://example.com/a" }, { url: "https://example.com/a", title: "Later title" }]);
    expect(result).toHaveLength(1);
    expect(result[0].title).toBe("Later title");
  });

  it("drops entries that are not http(s)", () => {
    const result = dedupeSources([{ url: "ftp://example.com/a" }, { url: "javascript:alert(1)" }, { url: "" }]);
    expect(result).toHaveLength(0);
  });
});

describe("fixture sources", () => {
  it("are all https and unique after normalization", () => {
    for (const url of FIXTURE_SOURCE_URLS) expect(url.startsWith("https://")).toBe(true);
    const normalized = FIXTURE_SOURCE_URLS.map(normalizeUrl);
    expect(new Set(normalized).size).toBe(FIXTURE_SOURCE_URLS.length);
  });
});
