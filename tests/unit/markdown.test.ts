import { describe, expect, it } from "vitest";
import { renderInline, safeHref } from "../../src/web/lib/markdown";

describe("inline markdown for answers", () => {
  it("renders a markdown link as an anchor instead of raw brackets", () => {
    const html = renderInline("See [the MoMA poster grid](https://example.com/grid) for the rules.");
    expect(html).toContain('<a href="https://example.com/grid" target="_blank" rel="noreferrer noopener">the MoMA poster grid</a>');
    expect(html).not.toContain("](https://example.com/grid)");
  });

  it("keeps the label escaped inside the link text", () => {
    const html = renderInline("[<script>x</script>](https://example.com)");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("still linkifies bare URLs and never double-wraps a markdown link", () => {
    const html = renderInline("A [label](https://a.example/x) and https://b.example/y");
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html).toContain('href="https://a.example/x"');
    expect(html).toContain('href="https://b.example/y"');
  });

  it("refuses a non-http destination", () => {
    expect(safeHref("javascript:alert(1)")).toBe("#");
    const html = renderInline("[x](javascript:alert(1))");
    expect(html).not.toContain("<a href=\"javascript");
    expect(html).not.toContain("<a ");
  });
});
