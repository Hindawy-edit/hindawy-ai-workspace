import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The v2 roster lives in SQL, so the data contract is checked here: the two specialists exist as
 * separate agents, Gemma's QA slot is archived rather than deleted, and no GLM or Qwen endpoint is
 * seeded as free.
 */
const roster = readFileSync(new URL("../../migrations/0008_roster_v2_qwen_glm.sql", import.meta.url), "utf8");
const findings = readFileSync(new URL("../../migrations/0009_qwen_endpoint_findings.sql", import.meta.url), "utf8");

describe("v2 roster migration", () => {
  it("adds Qwen and GLM as two separate agents with their own canonical models", () => {
    expect(roster).toContain("'qwen_multilingual_qa'");
    expect(roster).toContain("'glm_vision_ocr'");
    expect(roster).toContain("'cm_qwen38'");
    expect(roster).toContain("'cm_glm46v'");
    const qwenRow = roster.indexOf("'qwen_multilingual_qa'");
    const glmRow = roster.indexOf("'glm_vision_ocr'");
    expect(qwenRow).toBeGreaterThan(0);
    expect(glmRow).toBeGreaterThan(0);
    expect(qwenRow).not.toBe(glmRow);
  });

  it("archives Gemma's QA slot instead of deleting it", () => {
    expect(roster).toMatch(/UPDATE agents SET enabled = 0, archived_at =/);
    expect(roster).toContain("WHERE slug = 'reviewer'");
    expect(roster).not.toMatch(/DELETE FROM agents/i);
  });

  it("seeds every new endpoint unverified or locked, never free", () => {
    expect(roster).not.toContain("'free_active'");
    expect(roster).toContain("'ep_zai_glm46v'");
    expect(roster).toContain("'ep_bigmodel_glm46v'");
    expect(roster).toContain("'paid_locked'");
  });

  it("records the real Qwen probe outcomes", () => {
    expect(findings).toContain("ep_or_qwen38");
    expect(findings).toContain("'unavailable'");
    expect(findings).toContain("free_shared_quota");
  });
});
