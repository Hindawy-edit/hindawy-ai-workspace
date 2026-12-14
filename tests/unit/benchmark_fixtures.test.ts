import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIXTURES } from "../../src/worker/benchmark/fixtures.generated";

const MIGRATION = readFileSync(new URL("../../migrations/0018_benchmark_cases_and_quota.sql", import.meta.url), "utf8");

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("benchmark fixtures", () => {
  it("embeds exactly the bytes that are committed in the repository", () => {
    for (const [key, fixture] of Object.entries(FIXTURES)) {
      const onDisk = readFileSync(new URL("../../" + fixture.path, import.meta.url));
      const embedded = Buffer.from(fixture.base64, "base64");
      expect(sha256(onDisk), key + " file hash").toBe(fixture.sha256);
      expect(sha256(embedded), key + " embedded hash").toBe(fixture.sha256);
      expect(embedded.length, key + " byte size").toBe(fixture.bytes);
    }
  });

  it("names a fixture that exists, with a matching hash, in every non-text case", () => {
    const refs = [...MIGRATION.matchAll(/"key":"([a-z_0-9]+)","sha256":"([0-9a-f]{64})"/g)];
    expect(refs.length).toBeGreaterThanOrEqual(9);
    for (const [, key, hash] of refs) {
      const fixture = FIXTURES[key];
      expect(fixture, key + " is embedded").toBeTruthy();
      expect(fixture.sha256, key + " case hash").toBe(hash);
    }
  });

  it("keeps image, video and audio fixtures distinguishable", () => {
    expect(FIXTURES.b_poster.mime).toBe("image/png");
    expect(FIXTURES.d_scenes.mime).toBe("video/mp4");
    expect(FIXTURES.d_audio.mime).toBe("audio/wav");
  });
});
