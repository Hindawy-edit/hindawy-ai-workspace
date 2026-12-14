import { describe, expect, it } from "vitest";
import { estimateTokens, promptSectionsFromParts, promptSectionsFor } from "../../src/worker/agents/call";

describe("prompt section accounting", () => {
  it("counts system plus prompt length as the total, with separators in other", () => {
    const system = "SYS";
    const parts = [
      { section: "brief" as const, text: "USER BRIEF" },
      { section: "prior_outputs" as const, text: "AGENT OUTPUT" },
      { section: "feedback" as const, text: "REVIEW" },
      { section: "sources" as const, text: "SOURCES" },
    ];
    const sections = promptSectionsFromParts(system, parts);
    const prompt = parts.map((p) => p.text).join("\n\n");
    expect(sections.total).toBe(system.length + prompt.length);
    const named = sections.sources + sections.prior_outputs + sections.task_text + sections.feedback + sections.brief;
    expect(sections.other).toBe(prompt.length - named);
    expect(sections.brief).toBe("USER BRIEF".length);
    expect(sections.feedback).toBe("REVIEW".length);
  });

  it("skips empty parts without inventing separators for them", () => {
    const sections = promptSectionsFromParts("SYS", [
      { section: "task_text", text: "one" },
      { section: "task_text", text: "" },
      { section: "task_text", text: "two" },
    ]);
    expect(sections.total).toBe(3 + "one\n\ntwo".length);
    expect(sections.task_text).toBe(6);
    expect(sections.other).toBe(2);
  });

  it("keeps the single-prompt helper exact too", () => {
    const sections = promptSectionsFor("SYS", "PROMPT");
    expect(sections.total).toBe(9);
    expect(sections.task_text).toBe(6);
    expect(sections.system).toBe(3);
  });
});

describe("token estimate", () => {
  it("charges Arabic script about twice as much per character as Latin", () => {
    const latin = "The team decides between building and buying.";
    const arabic = "الفريق يقرر بين البناء والشراء، ثم توصية واحدة.";
    const latinTokens = estimateTokens(latin);
    const arabicTokens = estimateTokens(arabic);
    expect(latinTokens).toBeGreaterThan(0);
    // Per character, Arabic must cost roughly double: that is the whole point of the split.
    expect(arabicTokens / arabic.length).toBeGreaterThan((latinTokens / latin.length) * 1.5);
  });

  it("never returns zero for empty text", () => {
    expect(estimateTokens("")).toBe(1);
  });
});
