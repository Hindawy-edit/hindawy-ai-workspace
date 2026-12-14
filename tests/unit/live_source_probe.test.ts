import { describe, expect, it } from "vitest";
import { verifySource } from "../../src/worker/research/sources";

/**
 * Live probe against the real pages that produced the owner's source-quality complaint.
 * Skipped in normal runs (no network in CI): run with RUN_LIVE=1 npx vitest run tests/unit/live_source_probe.test.ts
 */
describe.skipIf(!process.env.RUN_LIVE)("live source verification", () => {
  it("rejects the 404 parking page that used to be listed as a source", async () => {
    const result = await verifySource("https://saasmotiondesign.com", "Site Not Found | Framer", ["motion", "design"]);
    console.log("saasmotiondesign.com ->", JSON.stringify(result));
    expect(result.status).not.toBe("verified");
  }, 30000);

  it("rejects the 403 page that used to be listed as a source", async () => {
    const result = await verifySource(
      "https://www.fiverr.com/hanz_dev/create-a-saas-product-demo-video-with-claude-opus-motion-design",
      "It needs a human touch",
      ["saas", "motion", "design"],
    );
    console.log("fiverr ->", JSON.stringify(result));
    expect(result.status).not.toBe("verified");
  }, 30000);

  it("resolves a real page title instead of the nav label", async () => {
    const result = await verifySource("https://www.sonidesigner.com/articles/article07", "المقالات", ["collage"]);
    console.log("sonidesigner ->", JSON.stringify(result));
    expect(result.title.length).toBeGreaterThan(0);
    expect(result.title).not.toBe("المقالات");
  }, 30000);

  it("keeps a page that exists and answers the query", async () => {
    const result = await verifySource(
      "https://ilustromania.com/artistic-fields/collage",
      "Collage Explained: History, Techniques & Iconic Artists",
      ["collage"],
    );
    console.log("ilustromania ->", JSON.stringify(result));
    // The site blocks some datacenter IPs with 403; the production run verified it with HTTP 200.
    // Either outcome is correct behaviour: verified with a real title, or dropped when the fetch is refused.
    if (result.status === "verified") expect(result.title.toLowerCase()).toContain("collage");
    else expect(["failed", "unreachable"]).toContain(result.status);
  }, 30000);
});
