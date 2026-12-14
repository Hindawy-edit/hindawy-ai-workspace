// Media routing and hard limit enforcement for the Video & Visual Intelligence group.
//
// Pure functions only: no database, no network, no clock. Every rule below comes from the
// three-agent change order (sections 5, 11 and 12) and from the model cards it cites.
//
// The point of this module is that a video is not sent to every specialist. The task shape
// decides the primary agent, at most one secondary agent, and the constraints that must hold
// before a request is dispatched. The router is deterministic first; no model is consulted.

/** Agent slugs of the three video/visual specialists. One slug per canonical model. */
export const VIDEO_AGENT_SLUGS = {
  fullVideo: "qwen_omni_full_video",
  superVl: "graphic_analyst",
  nanoOmni: "motion_analyst",
} as const;

export type VideoAgentSlug = (typeof VIDEO_AGENT_SLUGS)[keyof typeof VIDEO_AGENT_SLUGS];

export const SPECIALIST_SLUGS: string[] = Object.values(VIDEO_AGENT_SLUGS);

export interface MediaLimits {
  canonicalModelId: string;
  /** null means the endpoint documents no numeric limit for this media type. */
  maxVideoSeconds: number | null;
  maxAudioSeconds: number | null;
  maxImageCount: number | null;
  /** Frame sampling caps, only where the model card states them. */
  fps1080p: number | null;
  frames1080p: number | null;
  fps720p: number | null;
  frames720p: number | null;
  /** Speech languages the model card actually supports. */
  speechLanguages: string[];
  acceptsVideo: boolean;
  acceptsAudio: boolean;
  acceptsImage: boolean;
}

/**
 * Documented limits, re-checked at implementation time against the model cards and the
 * provider endpoint records. Where a provider is stricter, the provider row wins at dispatch.
 */
export const MEDIA_LIMITS: Record<string, MediaLimits> = {
  cm_qwen_omni_flash: {
    canonicalModelId: "cm_qwen_omni_flash",
    maxVideoSeconds: 7200,
    maxAudioSeconds: 10800,
    maxImageCount: null,
    fps1080p: null,
    frames1080p: null,
    fps720p: null,
    frames720p: null,
    speechLanguages: ["multilingual"],
    acceptsVideo: true,
    acceptsAudio: true,
    acceptsImage: true,
  },
  cm_super_vl: {
    canonicalModelId: "cm_super_vl",
    maxVideoSeconds: null,
    maxAudioSeconds: null,
    maxImageCount: 32,
    fps1080p: null,
    frames1080p: null,
    fps720p: null,
    frames720p: null,
    speechLanguages: [],
    acceptsVideo: false,
    acceptsAudio: false,
    acceptsImage: true,
  },
  cm_nano_omni: {
    canonicalModelId: "cm_nano_omni",
    maxVideoSeconds: 120,
    maxAudioSeconds: 3600,
    maxImageCount: null,
    fps1080p: 1,
    frames1080p: 128,
    fps720p: 2,
    frames720p: 256,
    speechLanguages: ["en"],
    acceptsVideo: true,
    acceptsAudio: true,
    acceptsImage: true,
  },
};

export type MediaTaskType =
  | "long_video"
  | "short_video"
  | "short_video_arabic"
  | "static_visual"
  | "keyframes"
  | "motion_audio"
  | "unclear";

export interface MediaAssetRef {
  kind?: string;
  filename?: string;
  duration_seconds?: number | null;
  language?: string | null;
}

export interface MediaRouteInput {
  brief: string;
  assets?: MediaAssetRef[];
  mode?: string;
}

export interface MediaRoute {
  task_type: MediaTaskType;
  /** The agent that does the work. */
  primary: VideoAgentSlug;
  /** At most one second specialist, or null when the task does not need one. */
  secondary: VideoAgentSlug | null;
  /** Every agent the dispatcher may use, primary first. Never all three by default. */
  agents: VideoAgentSlug[];
  notes: string[];
  constraints: string[];
}

const ARABIC_SCRIPT = /[\u0600-\u06FF]/;
const ARABIC_WORDS = /\b(arabic|egyptian arabic|masri)\b/i;
const VIDEO_WORDS = /\b(video|clip|reel|footage|screen recording)\b/i;
const IMAGE_WORDS = /\b(image|photo|screenshot|still|poster|keyframe|frame|design|graphic|banner|thumbnail)\b/i;
const AUDIO_WORDS = /\b(audio|voice|speech|transcri|podcast|narration)\b/i;
const LONG_WORDS = /\b(long|full|whole|entire|scene by scene|scene-by-scene|timeline|walkthrough|explainer|minute|hour)\b/i;
const KEYFRAME_WORDS = /\b(keyframes?|key frames?|styleframes?|style frames?|selected frames|frames from)\b/i;

/** True when the request is about Arabic speech or Arabic on-screen text. */
export function mentionsArabic(input: MediaRouteInput): boolean {
  if (ARABIC_SCRIPT.test(input.brief)) return true;
  if (ARABIC_WORDS.test(input.brief)) return true;
  return (input.assets ?? []).some((a) => (a.language ?? "").toLowerCase().startsWith("ar"));
}

function mediaKinds(assets: MediaAssetRef[]): Set<string> {
  const kinds = new Set<string>();
  for (const a of assets) {
    const kind = (a.kind ?? "").toLowerCase();
    if (kind) kinds.add(kind);
    const name = (a.filename ?? "").toLowerCase();
    if (/\.(mp4|mov|webm|mkv|avi|m4v)$/.test(name)) kinds.add("video");
    else if (/\.(wav|mp3|m4a|aac|flac|ogg)$/.test(name)) kinds.add("audio");
    else if (/\.(png|jpe?g|webp|gif|heic|avif|bmp|tiff?)$/.test(name)) kinds.add("image");
  }
  return kinds;
}

function longestVideoSeconds(assets: MediaAssetRef[]): number | null {
  let longest: number | null = null;
  for (const a of assets) {
    const d = typeof a.duration_seconds === "number" && Number.isFinite(a.duration_seconds) ? a.duration_seconds : null;
    if (d !== null && (longest === null || d > longest)) longest = d;
  }
  return longest;
}

/** The task shape, from the brief and the attached media. Deterministic. */
export function detectMediaTask(input: MediaRouteInput): MediaTaskType {
  const brief = input.brief ?? "";
  const assets = input.assets ?? [];
  const kinds = mediaKinds(assets);
  const duration = longestVideoSeconds(assets);
  const arabic = mentionsArabic(input);
  const hasVideo = kinds.has("video") || (VIDEO_WORDS.test(brief) && !kinds.has("image"));
  const hasImage = kinds.has("image") || IMAGE_WORDS.test(brief);
  const hasAudio = kinds.has("audio") || AUDIO_WORDS.test(brief);
  const nanoLimit = MEDIA_LIMITS.cm_nano_omni.maxVideoSeconds ?? 120;

  if (hasVideo) {
    const long = (duration !== null && duration > nanoLimit) || LONG_WORDS.test(brief);
    if (long) return "long_video";
    if (KEYFRAME_WORDS.test(brief)) return "keyframes";
    if (arabic) return "short_video_arabic";
    if (hasAudio || /\b(speech|spoken|voice|dialogue|narration)\b/i.test(brief)) return "motion_audio";
    return "short_video";
  }
  if (hasAudio) return arabic ? "short_video_arabic" : "motion_audio";
  if (KEYFRAME_WORDS.test(brief)) return "keyframes";
  if (hasImage) return "static_visual";
  return "unclear";
}

/**
 * Deterministic dispatch. A long video goes to the full-video analyst first and only selected
 * frames reach the visual analyst; the two-minute model is never handed a long video. Arabic
 * speech never goes to the English-only model as the speech recogniser.
 */
export function routeMediaTask(input: MediaRouteInput): MediaRoute {
  const task = detectMediaTask(input);
  const { fullVideo, superVl, nanoOmni } = VIDEO_AGENT_SLUGS;

  switch (task) {
    case "long_video":
      return {
        task_type: task,
        primary: fullVideo,
        secondary: superVl,
        agents: [fullVideo, superVl],
        notes: [
          "Full video to the Omni analyst first; only selected keyframes go to the visual analyst.",
          "The two-minute audio/temporal model is not sent the long video in one request.",
        ],
        constraints: [
          "QwenCloud free quota must be active for this model before dispatch, otherwise the run returns a limitation instead of a paid route.",
          "Chunk any audio/temporal subtask into clips of 120 seconds or less with preserved source offsets.",
        ],
      };
    case "short_video_arabic":
      return {
        task_type: task,
        primary: fullVideo,
        secondary: superVl,
        agents: [fullVideo, superVl],
        notes: [
          "Arabic speech is handled by the multilingual Omni analyst, not by the English-only model.",
          "The visual analyst gets selected frames only.",
        ],
        constraints: ["Do not route Arabic speech transcription to the Nano Omni model: its documented speech language is English."],
      };
    case "short_video":
      return {
        task_type: task,
        primary: nanoOmni,
        secondary: fullVideo,
        agents: [nanoOmni, fullVideo],
        notes: [
          "Short English clip: audio/temporal evidence from the Nano Omni model.",
          "The Omni analyst is the optional second opinion for broader creative interpretation.",
        ],
        constraints: [
          "Video must be 120 seconds or less; 1080p at 1 FPS (128 frames) or 720p at 2 FPS (256 frames).",
          "English speech only. Any Arabic speech reroutes to the multilingual Omni analyst.",
        ],
      };
    case "keyframes":
      return {
        task_type: task,
        primary: superVl,
        secondary: fullVideo,
        agents: [superVl, fullVideo],
        notes: [
          "Selected keyframes go to the visual analyst with their source timestamps.",
          "The Omni analyst is used only when the frame selection needs scene context from the video.",
        ],
        constraints: ["Every frame keeps its source timestamp and frame index; no invented timestamps."],
      };
    case "static_visual":
      return {
        task_type: task,
        primary: superVl,
        secondary: null,
        agents: [superVl],
        notes: [
          "A single still image goes to the visual analyst.",
          "GLM-4.6V-Flash or Qwen3.8-27B may give an independent second critique when OCR or language needs it; neither video model is used by default.",
        ],
        constraints: ["Stills only: no video or audio payload is sent to this model."],
      };
    case "motion_audio":
      return {
        task_type: task,
        primary: nanoOmni,
        secondary: fullVideo,
        agents: [nanoOmni, fullVideo],
        notes: [
          "Audio and temporal evidence from the Nano Omni model within its documented limits.",
          "The Omni analyst covers multilingual or long-context audio that this model cannot.",
        ],
        constraints: ["Audio up to 60 minutes per request, WAV or MP3, 8 kHz or higher.", "English speech only for transcription."],
      };
    case "unclear":
    default:
      return {
        task_type: "unclear",
        primary: superVl,
        secondary: null,
        agents: [superVl],
        notes: ["No media shape detected in the request; the visual analyst is the safe default for visual work."],
        constraints: [],
      };
  }
}

export type LimitVerdictCode = "ok" | "chunk_required" | "route_elsewhere" | "too_long" | "unsupported_media";

export interface LimitVerdict {
  ok: boolean;
  code: LimitVerdictCode;
  reason: string;
}

const OK: LimitVerdict = { ok: true, code: "ok", reason: "" };

/**
 * Checked before a request leaves the backend. A limit is never left to the provider to
 * truncate silently: an over-long clip must be chunked or rerouted, and the caller is told.
 */
export function enforceMediaLimits(canonicalModelId: string, asset: MediaAssetRef, arabicSpeech = false): LimitVerdict {
  const limits = MEDIA_LIMITS[canonicalModelId];
  if (!limits) return { ok: false, code: "unsupported_media", reason: "no media limits are recorded for " + canonicalModelId };
  const kind = (asset.kind ?? "").toLowerCase();
  const isVideo = kind === "video";
  const isAudio = kind === "audio";
  const isImage = kind === "image";

  if (isVideo && !limits.acceptsVideo) {
    return {
      ok: false,
      code: "route_elsewhere",
      reason: canonicalModelId + " accepts still images only; extract keyframes or route the video to a video model",
    };
  }
  if (isAudio && !limits.acceptsAudio) {
    return { ok: false, code: "route_elsewhere", reason: canonicalModelId + " does not accept audio input" };
  }
  if (isImage && !limits.acceptsImage) {
    return { ok: false, code: "unsupported_media", reason: canonicalModelId + " does not accept image input" };
  }
  if (arabicSpeech && limits.speechLanguages.length > 0 && !limits.speechLanguages.includes("multilingual")) {
    return {
      ok: false,
      code: "route_elsewhere",
      reason: canonicalModelId + " documents English speech only; Arabic speech must go to a verified multilingual speech model",
    };
  }
  const duration = typeof asset.duration_seconds === "number" && Number.isFinite(asset.duration_seconds) ? asset.duration_seconds : null;
  if (duration === null) return OK;
  if (isVideo && limits.maxVideoSeconds !== null && duration > limits.maxVideoSeconds) {
    return {
      ok: false,
      code: "chunk_required",
      reason: "video is " + duration + "s, above the documented " + limits.maxVideoSeconds + "s limit for " + canonicalModelId,
    };
  }
  if (isAudio && limits.maxAudioSeconds !== null && duration > limits.maxAudioSeconds) {
    return {
      ok: false,
      code: "chunk_required",
      reason: "audio is " + duration + "s, above the documented " + limits.maxAudioSeconds + "s limit for " + canonicalModelId,
    };
  }
  return OK;
}

export interface MediaChunk {
  source_start_ms: number;
  source_end_ms: number;
}

/**
 * Splits a long clip into valid chunks with a small overlap so a transition at a boundary is
 * not lost. Offsets are absolute in the source, and the caller adds them back to every
 * chunk-relative timestamp before merging.
 */
export function planChunks(durationSeconds: number, maxSeconds = 120, overlapSeconds = 1.5): MediaChunk[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0) return [];
  const durationMs = Math.round(durationSeconds * 1000);
  const maxMs = Math.round(maxSeconds * 1000);
  const overlapMs = Math.max(0, Math.round(overlapSeconds * 1000));
  if (durationMs <= maxMs) return [{ source_start_ms: 0, source_end_ms: durationMs }];
  const chunks: MediaChunk[] = [];
  let start = 0;
  while (start < durationMs) {
    const end = Math.min(start + maxMs, durationMs);
    chunks.push({ source_start_ms: start, source_end_ms: end });
    if (end >= durationMs) break;
    start = end - overlapMs;
  }
  return chunks;
}

/** Applies a chunk offset to a chunk-relative model timestamp. */
export function applyChunkOffset(timestampMs: number, chunk: MediaChunk): number {
  return Math.max(0, Math.round(timestampMs) + chunk.source_start_ms);
}
