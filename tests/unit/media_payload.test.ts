import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES,
  buildMediaPayload,
  imageDataUrl,
  mediaLimitVerdicts,
  mediaNote,
  toBase64,
  type MediaFile,
} from "../../src/worker/agents/media_payload";
import { geminiInlineImage } from "../../src/worker/providers/gemini";

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function file(overrides: Partial<MediaFile> = {}): MediaFile {
  return {
    id: "att_1",
    filename: "scene-one.jpg",
    mime_type: "image/jpeg",
    status: "ready",
    bytes: JPEG_BYTES,
    ...overrides,
  };
}

describe("toBase64", () => {
  it("encodes bytes the way a data URL needs", () => {
    expect(toBase64(new Uint8Array([0x68, 0x69]))).toBe("aGk=");
  });

  it("survives a payload larger than one chunk", () => {
    const big = new Uint8Array(70000).fill(0x41);
    expect(toBase64(big)).toHaveLength(Math.ceil(70000 / 3) * 4);
  });
});

describe("buildMediaPayload", () => {
  it("turns a ready jpeg into an inline image part", () => {
    const payload = buildMediaPayload([file()]);
    expect(payload.parts).toHaveLength(1);
    expect(payload.sent[0]).toEqual({ id: "att_1", filename: "scene-one.jpg", mime_type: "image/jpeg", byte_size: 10 });
    const part = payload.parts[0];
    expect(part.type).toBe("image_url");
    if (part.type === "image_url") expect(part.image_url.url.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(payload.skipped).toEqual([]);
  });

  it("keeps the real MIME type instead of assuming jpeg", () => {
    const payload = buildMediaPayload([file({ mime_type: "image/png", filename: "poster.png" })]);
    const part = payload.parts[0];
    if (part.type === "image_url") expect(part.image_url.url.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("refuses a file that is not an image and says why", () => {
    const payload = buildMediaPayload([file({ mime_type: "application/pdf", filename: "brief.pdf" })]);
    expect(payload.parts).toEqual([]);
    expect(payload.skipped[0].reason).toMatch(/images only/);
  });

  it("refuses an upload that never finished", () => {
    const payload = buildMediaPayload([file({ status: "pending" })]);
    expect(payload.parts).toEqual([]);
    expect(payload.skipped[0].reason).toMatch(/pending/);
  });

  it("refuses bytes it could not read", () => {
    const payload = buildMediaPayload([file({ bytes: null, readError: "the stored object is missing" })]);
    expect(payload.parts).toEqual([]);
    expect(payload.skipped[0].reason).toBe("the stored object is missing");
  });

  it("refuses an empty object", () => {
    const payload = buildMediaPayload([file({ bytes: new Uint8Array(0) })]);
    expect(payload.skipped[0].reason).toMatch(/empty/);
  });

  it("refuses an image over the size limit", () => {
    const payload = buildMediaPayload([file({ bytes: new Uint8Array(MAX_IMAGE_BYTES + 1) })]);
    expect(payload.parts).toEqual([]);
    expect(payload.skipped[0].reason).toMatch(/over the/);
  });

  it("caps how many images are transmitted and reports the rest", () => {
    const files = Array.from({ length: 6 }, (_, i) => file({ id: "att_" + i, filename: "img-" + i + ".jpg" }));
    const payload = buildMediaPayload(files, { maxImages: 2 });
    expect(payload.parts).toHaveLength(2);
    expect(payload.skipped).toHaveLength(4);
    expect(payload.considered).toBe(6);
  });

  it("returns an empty payload when the message had no files", () => {
    const payload = buildMediaPayload([]);
    expect(payload.considered).toBe(0);
    expect(payload.parts).toEqual([]);
    expect(mediaNote(payload, true)).toBe("");
  });
});

describe("mediaNote", () => {
  it("tells an image-capable agent what it is looking at", () => {
    const note = mediaNote(buildMediaPayload([file()]), true);
    expect(note).toMatch(/IMAGES TRANSMITTED WITH THIS MESSAGE \(1\)/);
    expect(note).toMatch(/scene-one\.jpg/);
  });

  it("tells a text-only agent it received nothing, so it cannot claim a visual analysis", () => {
    const note = mediaNote(buildMediaPayload([file()]), false);
    expect(note).toMatch(/FILES NOT TRANSMITTED/);
    expect(note).toMatch(/Do not describe, guess or claim to have analysed/);
  });

  it("reports the files that could not be sent alongside the ones that were", () => {
    const note = mediaNote(
      buildMediaPayload([file(), file({ id: "att_2", filename: "clip.mp4", mime_type: "video/mp4" })]),
      true,
    );
    expect(note).toMatch(/IMAGES TRANSMITTED/);
    expect(note).toMatch(/NOT TRANSMITTED: clip\.mp4/);
  });

  it("says plainly when nothing reached the model", () => {
    const note = mediaNote(buildMediaPayload([file({ mime_type: "video/mp4", filename: "clip.mp4" })]), true);
    expect(note).toMatch(/NO FILE CONTENTS REACHED YOU/);
  });
});

describe("mediaLimitVerdicts", () => {
  it("refuses a video for an image-only canonical model", () => {
    const lines = mediaLimitVerdicts("cm_super_vl", [{ filename: "scene.mp4", mime_type: "video/mp4" }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("scene.mp4 (video)");
    expect(lines[0]).toMatch(/accepts still images only/);
  });

  it("says nothing when the model accepts the kind of file", () => {
    expect(mediaLimitVerdicts("cm_nano_omni", [{ filename: "scene.mp4", mime_type: "video/mp4" }])).toEqual([]);
    expect(mediaLimitVerdicts("cm_super_vl", [{ filename: "a.jpg", mime_type: "image/jpeg" }])).toEqual([]);
  });

  it("refuses media for a model with no recorded limits", () => {
    const lines = mediaLimitVerdicts(null, [{ filename: "voice.mp3", mime_type: "audio/mpeg" }]);
    expect(lines[0]).toContain("voice.mp3 (audio)");
    expect(lines[0]).toMatch(/no media limits are recorded/);
  });

  it("ignores files that are not media", () => {
    expect(mediaLimitVerdicts("cm_super_vl", [{ filename: "brief.pdf", mime_type: "application/pdf" }])).toEqual([]);
  });
});

describe("imageDataUrl and geminiInlineImage", () => {
  it("round-trips the MIME type into the Gemini inline part", () => {
    const inline = geminiInlineImage(imageDataUrl("image/webp", JPEG_BYTES));
    expect(inline.inline_data.mime_type).toBe("image/webp");
    expect(inline.inline_data.data).toBe(toBase64(JPEG_BYTES));
  });
});
