import { describe, expect, it } from "vitest";
import { buildTaskQuery, partitionNewSources } from "../../src/worker/agents/engine";

describe("buildTaskQuery", () => {
  it("uses the task title and the planner's brief for that task, not the whole message", () => {
    const message =
      "Compare Swiss International Style poster design with Bauhaus typography: history of each, their key rules, and a practical checklist for using them in a modern brand system. Cite real sources.";
    const query = buildTaskQuery("Research Bauhaus Typography", "Bauhaus letterforms, grids and type rules", message);
    expect(query.startsWith("Research Bauhaus Typography")).toBe(true);
    expect(query).toContain("Bauhaus letterforms");
    expect(query).not.toContain("practical checklist");
  });

  it("keeps two research tasks in one run on different search strings", () => {
    const message = "Compare Swiss International Style poster design with Bauhaus typography.";
    const a = buildTaskQuery("Research Swiss International Style", "Swiss grid, asymmetric layout", message);
    const b = buildTaskQuery("Research Bauhaus Typography", "Bauhaus letterforms and type rules", message);
    expect(a).not.toBe(b);
  });

  it("falls back to a short slice of the message when the planner wrote no brief", () => {
    const query = buildTaskQuery("Research collage", "", "Explain the collage style in art and design with real sources.");
    expect(query.startsWith("Research collage")).toBe(true);
    expect(query.length).toBeLessThanOrEqual(200);
    expect(query).toContain("collage style");
  });

  it("caps the query at 200 characters", () => {
    const query = buildTaskQuery("T", "x ".repeat(400), "");
    expect(query.length).toBeLessThanOrEqual(200);
  });
});

describe("partitionNewSources", () => {
  it("drops a page another task in the same run already saved", () => {
    const taken = new Set<string>();
    const first = partitionNewSources(
      [{ url: "https://example.com/swiss" }, { url: "https://example.com/grid" }],
      taken,
    );
    expect(first.fresh).toHaveLength(2);
    expect(first.duplicates).toHaveLength(0);

    const second = partitionNewSources(
      [{ url: "https://example.com/swiss/" }, { url: "https://example.com/bauhaus" }],
      taken,
    );
    expect(second.fresh.map((item) => item.url)).toEqual(["https://example.com/bauhaus"]);
    expect(second.duplicates).toEqual(["https://example.com/swiss/"]);
  });

  it("returns nothing fresh when every result is a repeat", () => {
    const taken = new Set<string>(["https://example.com/a"]);
    const result = partitionNewSources([{ url: "https://example.com/a" }], taken);
    expect(result.fresh).toHaveLength(0);
    expect(result.duplicates).toHaveLength(1);
  });
});
