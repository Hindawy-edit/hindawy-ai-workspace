import { Hono } from "hono";
import type { AppEnv } from "../env";
import { all, first, run } from "../db";
import { ApiError } from "../lib/errors";
import { nowIso, prefixed } from "../lib/ids";
import { completeUploadSchema, createReferenceSchema, moodboardItemsSchema, moodboardSchema, presignSchema, researchSearchSchema } from "../../shared/schemas";
import { audit } from "../events";
import { createResearchTools } from "../research/tools";
import { saveSources } from "../research/sources";
import { isMockMode } from "../providers";
import { usageSnapshot } from "../quota";
import { fileStore, type FileStore } from "../storage";

const MAX_BYTES = 25 * 1024 * 1024;
const ALLOWED_MIME = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
];

function kindFor(mime: string): "image" | "video" | "pdf" | "document" | "text" {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("text/")) return "text";
  return "document";
}

/** Checks the first bytes against the declared MIME type where a signature is known. */
function signatureMatches(bytes: Uint8Array, mime: string): boolean {
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length));
  if (mime === "image/png") return bytes[0] === 0x89 && ascii(1, 3) === "PNG";
  if (mime === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8;
  if (mime === "image/gif") return ascii(0, 3) === "GIF";
  if (mime === "image/webp") return ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP";
  if (mime === "application/pdf") return ascii(0, 4) === "%PDF";
  if (mime === "video/mp4" || mime === "video/quicktime") return ascii(4, 4) === "ftyp";
  if (mime === "video/webm") return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  if (mime.startsWith("text/") || mime.includes("wordprocessingml")) return true;
  return false;
}

export const libraryRoutes = new Hono<AppEnv>();

libraryRoutes.post("/uploads/presign", async (c) => {
  const env = c.env;
  const body = presignSchema.parse(await c.req.json());
  if (!ALLOWED_MIME.includes(body.mime_type)) {
    throw new ApiError("unsupported_type", "Unsupported file type: " + body.mime_type, 415);
  }
  if (body.byte_size > MAX_BYTES) {
    throw new ApiError("file_too_large", "Files are limited to 25 MB", 413);
  }
  const project = await first(env.DB, "SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL", body.project_id);
  if (!project) throw ApiError.notFound("Project");

  const id = prefixed("att");
  const r2Key = "uploads/" + id + "/" + body.filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80);
  await run(
    env.DB,
    "INSERT INTO attachments (id, project_id, r2_key, filename, mime_type, byte_size, kind, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
    id,
    body.project_id,
    r2Key,
    body.filename,
    body.mime_type,
    body.byte_size,
    kindFor(body.mime_type),
    nowIso(),
  );
  return c.json({
    attachment_id: id,
    upload_url: "/api/uploads/" + id + "/body",
    method: "PUT",
    max_bytes: MAX_BYTES,
    note: "Upload through the authenticated Worker endpoint; the R2 bucket stays private.",
  });
});

function requireStore(env: { FILES?: unknown; UPLOADS?: unknown }): FileStore {
  const store = fileStore(env);
  if (!store) {
    throw new ApiError(
      "storage_unavailable",
      "No file storage is configured on this deployment (neither R2 nor KV); upload and download are disabled",
      503,
    );
  }
  return store;
}

libraryRoutes.put("/uploads/:id/body", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM attachments WHERE id = ? AND status = 'pending'", id);
  if (!row) throw ApiError.notFound("Pending upload");
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.byteLength) throw new ApiError("empty_file", "Uploaded file is empty", 400);
  if (bytes.byteLength > MAX_BYTES) throw new ApiError("file_too_large", "Files are limited to 25 MB", 413);
  if (!signatureMatches(bytes, String(row.mime_type))) {
    throw new ApiError("signature_mismatch", "File signature does not match the declared type " + String(row.mime_type), 415);
  }
  await requireStore(env).put(String(row.r2_key), bytes, String(row.mime_type));
  await run(env.DB, "UPDATE attachments SET byte_size = ? WHERE id = ?", bytes.byteLength, id);
  return c.json({ attachment_id: id, stored: true, bytes: bytes.byteLength });
});

libraryRoutes.post("/uploads/complete", async (c) => {
  const env = c.env;
  const body = completeUploadSchema.parse(await c.req.json());
  const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM attachments WHERE id = ?", body.attachment_id);
  if (!row) throw ApiError.notFound("Attachment");
  const head = await requireStore(env).head(String(row.r2_key));
  if (!head) throw new ApiError("upload_missing", "No stored object for this attachment", 409);
  await run(env.DB, "UPDATE attachments SET status = 'ready' WHERE id = ?", body.attachment_id);
  return c.json({
    attachment: { id: body.attachment_id, filename: row.filename, mime_type: row.mime_type, byte_size: head.size, kind: row.kind, status: "ready" },
  });
});

libraryRoutes.get("/files/:id", async (c) => {
  const env = c.env;
  const row = await first<Record<string, unknown>>(env.DB, "SELECT * FROM attachments WHERE id = ?", c.req.param("id"));
  if (!row) throw ApiError.notFound("File");
  const object = await requireStore(env).get(String(row.r2_key));
  if (!object) throw ApiError.notFound("Stored object");
  return new Response(object.body, {
    headers: {
      "content-type": String(row.mime_type),
      "cache-control": "private, max-age=300",
      "content-disposition": 'inline; filename="' + String(row.filename).replace(/"/g, "") + '"',
    },
  });
});

libraryRoutes.get("/research", async (c) => {
  const projectId = c.req.query("project_id");
  const rows = projectId
    ? await all(c.env.DB, "SELECT * FROM research_sources WHERE project_id = ? ORDER BY created_at DESC LIMIT 100", projectId)
    : await all(c.env.DB, "SELECT * FROM research_sources ORDER BY created_at DESC LIMIT 100");
  return c.json({ sources: rows });
});

libraryRoutes.post("/research/search", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = researchSearchSchema.parse(await c.req.json());
  const tools = createResearchTools(env);
  const result = await tools.web_search({
    query: body.query,
    domains: body.domains,
    recencyDays: body.recency_days,
    maxResults: 8,
  });
  const saved = body.save
    ? await saveSources(env, {
        runId: null,
        projectId: body.project_id,
        items: result.results,
        provider: result.provider,
        verify: !isMockMode(env),
      })
    : [];
  await audit(env, "research.search", identity.email, body.project_id, { query: body.query, provider: result.provider });
  return c.json({ provider: result.provider, note: result.note, results: result.results, saved });
});

libraryRoutes.get("/references", async (c) => {
  const projectId = c.req.query("project_id");
  const rows = projectId
    ? await all(c.env.DB, "SELECT * FROM visual_references WHERE project_id = ? ORDER BY created_at DESC LIMIT 200", projectId)
    : await all(c.env.DB, "SELECT * FROM visual_references ORDER BY created_at DESC LIMIT 200");
  return c.json({
    references: rows.map((r: Record<string, unknown>) => ({
      ...r,
      style_tags: JSON.parse(String(r.style_tags ?? "[]")),
    })),
  });
});

libraryRoutes.post("/references", async (c) => {
  const env = c.env;
  const identity = c.get("identity");
  const body = createReferenceSchema.parse(await c.req.json());
  const id = prefixed("ref");
  await run(
    env.DB,
    "INSERT INTO visual_references (id, project_id, source_id, title, source_url, domain, designer, studio, published_at, category, style_tags, medium, discipline, preview_image_url, image_attribution, summary, observations, interpretation, confidence, verification_status, provenance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    body.project_id,
    body.source_id ?? null,
    body.title,
    body.source_url,
    new URL(body.source_url).host.replace(/^www\./, ""),
    body.designer ?? null,
    body.studio ?? null,
    body.published_at ?? null,
    body.category,
    JSON.stringify(body.style_tags ?? []),
    body.medium,
    body.discipline,
    body.preview_image_url ?? null,
    body.image_attribution ?? null,
    body.summary,
    body.observations,
    body.interpretation,
    body.confidence,
    "unverified",
    "owner:manual entry",
    nowIso(),
  );
  await audit(env, "reference.created", identity.email, id, { title: body.title });
  return c.json({ reference: await first(env.DB, "SELECT * FROM visual_references WHERE id = ?", id) }, 201);
});

libraryRoutes.get("/moodboards", async (c) => {
  const projectId = c.req.query("project_id");
  const boards = projectId
    ? await all(c.env.DB, "SELECT * FROM moodboards WHERE project_id = ? ORDER BY created_at DESC LIMIT 50", projectId)
    : await all(c.env.DB, "SELECT * FROM moodboards ORDER BY created_at DESC LIMIT 50");
  const items = await all(c.env.DB, "SELECT * FROM moodboard_items ORDER BY position ASC LIMIT 500");
  return c.json({ moodboards: boards, items });
});

libraryRoutes.post("/moodboards", async (c) => {
  const env = c.env;
  const body = moodboardSchema.parse(await c.req.json());
  const id = prefixed("mb");
  await run(
    env.DB,
    "INSERT INTO moodboards (id, project_id, name, description, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    body.project_id,
    body.name,
    body.description ?? "",
    nowIso(),
  );
  return c.json({ moodboard: await first(env.DB, "SELECT * FROM moodboards WHERE id = ?", id) }, 201);
});

libraryRoutes.post("/moodboards/:id/items", async (c) => {
  const env = c.env;
  const id = c.req.param("id");
  const body = moodboardItemsSchema.parse(await c.req.json());
  const board = await first(env.DB, "SELECT id FROM moodboards WHERE id = ?", id);
  if (!board) throw ApiError.notFound("Moodboard");
  let position = 0;
  for (const referenceId of body.reference_ids) {
    await run(
      env.DB,
      "INSERT OR IGNORE INTO moodboard_items (id, moodboard_id, reference_id, position, created_at) VALUES (?, ?, ?, ?, ?)",
      prefixed("mbi"),
      id,
      referenceId,
      position++,
      nowIso(),
    );
  }
  const items = await all(env.DB, "SELECT * FROM moodboard_items WHERE moodboard_id = ? ORDER BY position ASC", id);
  return c.json({ moodboard_id: id, items });
});

libraryRoutes.get("/bootstrap", async (c) => {
  const env = c.env;
  const projects = await all(env.DB, "SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100");
  const conversations = await all(env.DB, "SELECT * FROM conversations WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100");
  const agents = await all(env.DB, "SELECT id, slug, name, role, enabled, provider, model_id, last_health_status FROM agents ORDER BY created_at ASC");
  const runs = await all(env.DB, "SELECT id, status, mode, conversation_id, created_at FROM workflow_runs ORDER BY created_at DESC LIMIT 20");
  return c.json({
    app: { name: env.APP_NAME, environment: env.ENVIRONMENT, provider_mode: env.PROVIDER_MODE ?? "mock", auth_mode: env.AUTH_MODE },
    identity: c.get("identity"),
    projects,
    conversations,
    agents,
    runs,
    usage: await usageSnapshot(env),
  });
});

libraryRoutes.get("/audit", async (c) => {
  const rows = await all(c.env.DB, "SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 100");
  return c.json({ events: rows });
});
