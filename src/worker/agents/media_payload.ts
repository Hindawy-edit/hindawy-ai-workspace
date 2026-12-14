import type { Env } from "../env";
import type { Attachment } from "../../shared/types";
import type { ContentPart } from "../providers/types";
import { fileStore } from "../storage";
import { first } from "../db";
import { enforceMediaLimits, type MediaAssetRef } from "../routing/media";

/** Images the provider adapters can carry inline today. Anything else is refused, not guessed at. */
export const SENDABLE_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

export const MAX_IMAGE_PARTS = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export interface MediaFile {
  id: string;
  filename: string;
  mime_type: string;
  status: string;
  bytes: Uint8Array | null;
  /** Set when the bytes could not be loaded, so the reason survives into the prompt. */
  readError?: string;
}

export interface SentMedia {
  id: string;
  filename: string;
  mime_type: string;
  byte_size: number;
}

export interface MediaPayload {
  parts: ContentPart[];
  sent: SentMedia[];
  skipped: { filename: string; reason: string }[];
  /** How many attachments the message had, so a caller can tell "no files" from "files that could not go". */
  considered: number;
}

/**
 * Runs the recorded media limits against the files this message carries, for one agent's canonical
 * model. This is what keeps a video or audio file from being waved at an image-only model: the
 * verdict is stated in the prompt instead of the agent inventing an analysis of it.
 */
export function mediaLimitVerdicts(
  canonicalModelId: string | null | undefined,
  files: { filename: string; mime_type: string }[],
): string[] {
  const model = (canonicalModelId ?? "").trim();
  const lines: string[] = [];
  for (const file of files) {
    const mime = file.mime_type.toLowerCase();
    const kind = mime.startsWith("video/")
      ? "video"
      : mime.startsWith("audio/")
        ? "audio"
        : mime.startsWith("image/")
          ? "image"
          : null;
    if (!kind) continue;
    const asset: MediaAssetRef = { kind, filename: file.filename };
    const verdict = enforceMediaLimits(model, asset);
    if (!verdict.ok) lines.push(file.filename + " (" + kind + "): " + verdict.reason);
  }
  return lines;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function imageDataUrl(mimeType: string, bytes: Uint8Array): string {
  return "data:" + mimeType + ";base64," + toBase64(bytes);
}

/**
 * Turns loaded files into provider content parts. Pure on purpose: every rule about what may be
 * transmitted lives here and is testable without a provider, a store or a database.
 */
export function buildMediaPayload(
  files: MediaFile[],
  options: { maxImages?: number; maxBytes?: number } = {},
): MediaPayload {
  const maxImages = options.maxImages ?? MAX_IMAGE_PARTS;
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const payload: MediaPayload = { parts: [], sent: [], skipped: [], considered: files.length };

  for (const file of files) {
    if (payload.sent.length >= maxImages) {
      payload.skipped.push({ filename: file.filename, reason: "only the first " + maxImages + " images are transmitted" });
      continue;
    }
    if (file.status !== "ready") {
      payload.skipped.push({ filename: file.filename, reason: "the upload is " + file.status + ", so there are no stored bytes" });
      continue;
    }
    if (!file.bytes) {
      payload.skipped.push({ filename: file.filename, reason: file.readError ?? "the stored bytes could not be read" });
      continue;
    }
    if (!SENDABLE_IMAGE_MIMES.includes(file.mime_type)) {
      payload.skipped.push({
        filename: file.filename,
        reason: "this build transmits images only, so " + file.mime_type + " was not sent",
      });
      continue;
    }
    if (file.bytes.byteLength === 0) {
      payload.skipped.push({ filename: file.filename, reason: "the stored file is empty" });
      continue;
    }
    if (file.bytes.byteLength > maxBytes) {
      payload.skipped.push({
        filename: file.filename,
        reason: "the image is " + file.bytes.byteLength + " bytes, over the " + maxBytes + " byte limit",
      });
      continue;
    }
    payload.parts.push({ type: "image_url", image_url: { url: imageDataUrl(file.mime_type, file.bytes) } });
    payload.sent.push({
      id: file.id,
      filename: file.filename,
      mime_type: file.mime_type,
      byte_size: file.bytes.byteLength,
    });
  }

  return payload;
}

/** Reads the stored bytes for the message's attachments, keeping every failure visible. */
export async function loadMediaPayload(env: Env, attachments: Attachment[]): Promise<MediaPayload> {
  if (!attachments.length) return { parts: [], sent: [], skipped: [], considered: 0 };
  const store = fileStore(env);
  const files: MediaFile[] = [];

  for (const attachment of attachments) {
    const row = await first<{ r2_key: string; status: string; mime_type: string; filename: string }>(
      env.DB,
      "SELECT r2_key, status, mime_type, filename FROM attachments WHERE id = ?",
      attachment.id,
    );
    if (!row) {
      files.push({ ...attachment, bytes: null, readError: "the attachment record no longer exists" });
      continue;
    }
    const base = {
      id: attachment.id,
      filename: row.filename,
      mime_type: row.mime_type,
      status: row.status,
    };
    if (row.status !== "ready") {
      files.push({ ...base, bytes: null });
      continue;
    }
    if (!store) {
      files.push({ ...base, bytes: null, readError: "no file storage is configured on this deployment" });
      continue;
    }
    try {
      const object = await store.get(row.r2_key);
      if (!object) {
        files.push({ ...base, bytes: null, readError: "the stored object is missing" });
        continue;
      }
      const buffer = await new Response(object.body).arrayBuffer();
      files.push({ ...base, bytes: new Uint8Array(buffer) });
    } catch (error) {
      files.push({ ...base, bytes: null, readError: "reading the stored object failed: " + (error as Error).message });
    }
  }

  return buildMediaPayload(files);
}

/**
 * The prompt line that keeps the agent honest about what it did and did not receive. An agent that
 * cannot take images must be told so, because otherwise it invents a visual analysis.
 */
export function mediaNote(payload: MediaPayload, canReceiveImages: boolean): string {
  if (!payload.considered) return "";
  const lines: string[] = [];
  if (payload.sent.length && canReceiveImages) {
    lines.push(
      "IMAGES TRANSMITTED WITH THIS MESSAGE (" +
        payload.sent.length +
        "): " +
        payload.sent.map((s) => s.filename + " (" + s.mime_type + ", " + s.byte_size + " bytes)").join(", ") +
        ". Describe only what you can actually see in them, and say which file each observation comes from.",
    );
  } else if (payload.sent.length && !canReceiveImages) {
    lines.push(
      "FILES NOT TRANSMITTED: this agent's model does not accept image input, so you have NOT received the contents of " +
        payload.sent.map((s) => s.filename).join(", ") +
        ". Do not describe, guess or claim to have analysed them; say the visual content was unavailable to you.",
    );
  }
  if (!payload.sent.length && payload.skipped.length) {
    lines.push(
      "NO FILE CONTENTS REACHED YOU: none of the attached files could be transmitted (" +
        payload.skipped.map((s) => s.filename + ": " + s.reason).join("; ") +
        "). Do not describe or claim to have analysed them.",
    );
  } else if (payload.skipped.length) {
    lines.push(
      "NOT TRANSMITTED: " +
        payload.skipped.map((s) => s.filename + " (" + s.reason + ")").join("; ") +
        ". Do not describe or claim to have analysed those files.",
    );
  }
  return lines.join("\n\n");
}
