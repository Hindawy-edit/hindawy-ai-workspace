import { describe, expect, it } from "vitest";
import {
  MEDIA_LIMITS,
  SPECIALIST_SLUGS,
  VIDEO_AGENT_SLUGS,
  applyChunkOffset,
  detectMediaTask,
  enforceMediaLimits,
  mentionsArabic,
  planChunks,
  routeMediaTask,
} from "../../src/worker/routing/media";
import { endpointRejection, selectEndpoint, type EndpointCandidate } from "../../src/worker/routing/endpoints";

const { fullVideo, superVl, nanoOmni } = VIDEO_AGENT_SLUGS;

describe("media task detection", () => {
  it("reads a long video from its duration", () => {
    expect(detectMediaTask({ brief: "analyse this", assets: [{ kind: "video", duration_seconds: 600 }] })).toBe("long_video");
  });

  it("reads a short English clip", () => {
    expect(detectMediaTask({ brief: "what happens in this clip", assets: [{ kind: "video", duration_seconds: 45 }] })).toBe(
      "short_video",
    );
  });

  it("reads Arabic speech from the brief or the asset language", () => {
    expect(detectMediaTask({ brief: "فرغ الكلام في الفيديو", assets: [{ kind: "video", duration_seconds: 30 }] })).toBe(
      "short_video_arabic",
    );
    expect(detectMediaTask({ brief: "transcribe", assets: [{ kind: "video", duration_seconds: 30, language: "ar-EG" }] })).toBe(
      "short_video_arabic",
    );
  });

  it("reads a still image task", () => {
    expect(detectMediaTask({ brief: "critique this poster", assets: [{ kind: "image", filename: "poster.png" }] })).toBe(
      "static_visual",
    );
  });

  it("reads keyframes", () => {
    expect(detectMediaTask({ brief: "pick keyframes from this video", assets: [{ kind: "video", duration_seconds: 900 }] })).toBe(
      "long_video",
    );
    expect(detectMediaTask({ brief: "critique these keyframes", assets: [{ kind: "image", filename: "k1.png" }] })).toBe(
      "keyframes",
    );
  });

  it("does not call a plain text request a media task", () => {
    expect(detectMediaTask({ brief: "write me a short summary of the plan" })).toBe("unclear");
  });

  it("spots Arabic script", () => {
    expect(mentionsArabic({ brief: "اكتب ملخص" })).toBe(true);
    expect(mentionsArabic({ brief: "write a summary" })).toBe(false);
  });
});

describe("deterministic media routing", () => {
  it("routes a long video to the full-video analyst first and never to the two-minute model", () => {
    const route = routeMediaTask({ brief: "full breakdown of this video", assets: [{ kind: "video", duration_seconds: 1800 }] });
    expect(route.task_type).toBe("long_video");
    expect(route.primary).toBe(fullVideo);
    expect(route.agents[0]).toBe(fullVideo);
    expect(route.agents).not.toContain(nanoOmni);
  });

  it("routes Arabic speech to the multilingual analyst, not to the English-only model", () => {
    const route = routeMediaTask({ brief: "transcribe the Arabic speech", assets: [{ kind: "audio", duration_seconds: 90 }] });
    expect(route.primary).toBe(fullVideo);
    expect(route.agents).not.toContain(nanoOmni);
  });

  it("routes a short English clip to the audio/temporal analyst", () => {
    const route = routeMediaTask({ brief: "what happens in this clip", assets: [{ kind: "video", duration_seconds: 40 }] });
    expect(route.primary).toBe(nanoOmni);
  });

  it("routes a static graphic to the visual analyst alone", () => {
    const route = routeMediaTask({ brief: "critique this poster design", assets: [{ kind: "image", filename: "poster.png" }] });
    expect(route.primary).toBe(superVl);
    expect(route.agents).toEqual([superVl]);
  });

  it("never invokes all three specialists by default", () => {
    const briefs = [
      "full breakdown of this video",
      "what happens in this clip",
      "transcribe the Arabic speech",
      "critique this poster design",
      "critique these keyframes",
      "summarise this audio",
      "hello",
    ];
    for (const brief of briefs) {
      const route = routeMediaTask({ brief, assets: [{ kind: "video", duration_seconds: 60 }] });
      expect(route.agents.length).toBeLessThanOrEqual(2);
      expect(new Set(route.agents).size).toBe(route.agents.length);
    }
  });

  it("only ever names agents that exist in the specialist set", () => {
    for (const slug of [fullVideo, superVl, nanoOmni]) expect(SPECIALIST_SLUGS).toContain(slug);
  });
});

describe("media limit enforcement", () => {
  it("rejects a two-minute-plus clip for the short-clip model and asks for chunks", () => {
    const verdict = enforceMediaLimits("cm_nano_omni", { kind: "video", duration_seconds: 121 });
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("chunk_required");
  });

  it("accepts exactly two minutes", () => {
    expect(enforceMediaLimits("cm_nano_omni", { kind: "video", duration_seconds: 120 }).ok).toBe(true);
  });

  it("reroutes Arabic speech away from the English-only model", () => {
    const verdict = enforceMediaLimits("cm_nano_omni", { kind: "audio", duration_seconds: 30 }, true);
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("route_elsewhere");
  });

  it("refuses video for the stills-only visual model", () => {
    const verdict = enforceMediaLimits("cm_super_vl", { kind: "video", duration_seconds: 10 });
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe("route_elsewhere");
  });

  it("refuses audio longer than the documented hour", () => {
    expect(enforceMediaLimits("cm_nano_omni", { kind: "audio", duration_seconds: 3601 }).code).toBe("chunk_required");
  });

  it("accepts a long video on the full-video model up to two hours", () => {
    expect(enforceMediaLimits("cm_qwen_omni_flash", { kind: "video", duration_seconds: 7200 }).ok).toBe(true);
    expect(enforceMediaLimits("cm_qwen_omni_flash", { kind: "video", duration_seconds: 7201 }).code).toBe("chunk_required");
  });

  it("has no limits recorded for an unknown model", () => {
    expect(enforceMediaLimits("cm_unknown", { kind: "video" }).code).toBe("unsupported_media");
  });

  it("records the documented sampling caps", () => {
    expect(MEDIA_LIMITS.cm_nano_omni.fps1080p).toBe(1);
    expect(MEDIA_LIMITS.cm_nano_omni.frames1080p).toBe(128);
    expect(MEDIA_LIMITS.cm_nano_omni.fps720p).toBe(2);
    expect(MEDIA_LIMITS.cm_nano_omni.frames720p).toBe(256);
    expect(MEDIA_LIMITS.cm_nano_omni.speechLanguages).toEqual(["en"]);
  });
});

describe("chunk planning", () => {
  it("keeps a short clip whole", () => {
    expect(planChunks(90)).toEqual([{ source_start_ms: 0, source_end_ms: 90000 }]);
  });

  it("splits a long clip into valid chunks with overlap and full coverage", () => {
    const chunks = planChunks(300, 120, 1.5);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].source_start_ms).toBe(0);
    expect(chunks[chunks.length - 1].source_end_ms).toBe(300000);
    for (const chunk of chunks) expect(chunk.source_end_ms - chunk.source_start_ms).toBeLessThanOrEqual(120000);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].source_start_ms).toBeLessThan(chunks[i - 1].source_end_ms);
  });

  it("applies the source offset to chunk-relative timestamps", () => {
    const chunks = planChunks(300, 120, 1.5);
    expect(applyChunkOffset(2000, chunks[1])).toBe(2000 + chunks[1].source_start_ms);
  });

  it("returns nothing for a non-positive duration", () => {
    expect(planChunks(0)).toEqual([]);
    expect(planChunks(-5)).toEqual([]);
  });
});

describe("zero-spend endpoint states", () => {
  const ep = (o: Partial<EndpointCandidate> = {}): EndpointCandidate => ({
    endpoint_id: "ep1",
    canonical_model_id: "cm_qwen_omni_flash",
    provider_id: "qwencloud",
    provider_model_id: "qwen3.8-omni-flash",
    protocol: "openai-compatible",
    billing_status: "free_active",
    status: "free_active",
    enabled: 1,
    priority: 10,
    input_modalities: ["text", "video"],
    output_modalities: ["text"],
    ...o,
  });

  it("refuses a replaced and inactive endpoint", () => {
    expect(endpointRejection(ep({ status: "inactive_user_replaced" }), { production: false, required: ["text"] })).toBe(
      "replaced and inactive",
    );
  });

  it("refuses a credit-only endpoint", () => {
    expect(endpointRejection(ep({ billing_status: "free_credit_only" }), { production: false, required: ["text"] })).toBe(
      "free credit only: credits are not spendable under the zero-spend policy",
    );
  });

  it("refuses a low-quota endpoint", () => {
    expect(endpointRejection(ep({ billing_status: "free_quota_low" }), { production: false, required: ["text"] })).toBe(
      "free quota low: safety reserve reached",
    );
  });

  it("never falls back to a paid endpoint when the free one is inactive", () => {
    const selection = selectEndpoint(
      [ep({ status: "inactive_user_replaced", billing_status: "inactive_user_replaced" }), ep({ endpoint_id: "ep2", provider_id: "openrouter", billing_status: "paid_locked", status: "paid_locked" })],
      { production: true, required: ["text"] },
    );
    expect(selection.chosen).toBeNull();
    expect(selection.status).toBe("no_capable_endpoint");
  });
});
