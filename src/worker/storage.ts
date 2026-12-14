/**
 * One storage interface over two free backends.
 *
 * R2 needs billing details enabled on the account, Workers KV does not. The app therefore binds
 * whichever exists: R2 is preferred, KV is the fallback, and when neither is bound every file route
 * answers 503 storage_unavailable instead of crashing.
 */
export const MAX_STORED_BYTES = 25 * 1024 * 1024;

export interface StoredObject {
  body: ReadableStream;
  size: number;
  contentType: string;
}

export interface FileStore {
  kind: "r2" | "kv";
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  head(key: string): Promise<{ size: number; contentType: string } | null>;
  get(key: string): Promise<StoredObject | null>;
}

interface R2Like {
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  head(key: string): Promise<{ size: number; httpMetadata?: { contentType?: string } } | null>;
  get(key: string): Promise<{ body: ReadableStream; size: number; httpMetadata?: { contentType?: string } } | null>;
}

interface KVLike {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { metadata?: Record<string, unknown> }): Promise<void>;
  getWithMetadata(key: string, type: "arrayBuffer"): Promise<{ value: ArrayBuffer | null; metadata: Record<string, unknown> | null }>;
}

export function r2Store(bucket: R2Like): FileStore {
  return {
    kind: "r2",
    async put(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    async head(key) {
      const object = await bucket.head(key);
      if (!object) return null;
      return { size: object.size, contentType: object.httpMetadata?.contentType ?? "application/octet-stream" };
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return {
        body: object.body,
        size: object.size,
        contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
      };
    },
  };
}

export function kvStore(namespace: KVLike): FileStore {
  return {
    kind: "kv",
    async put(key, bytes, contentType) {
      if (bytes.byteLength > MAX_STORED_BYTES) {
        throw new Error("kv_value_too_large");
      }
      // Copy into a standalone ArrayBuffer: KV rejects a view into a larger buffer.
      const copy = bytes.slice().buffer;
      await namespace.put(key, copy, { metadata: { contentType, size: bytes.byteLength } });
    },
    async head(key) {
      const { value, metadata } = await namespace.getWithMetadata(key, "arrayBuffer");
      if (!value) return null;
      return {
        size: typeof metadata?.size === "number" ? metadata.size : value.byteLength,
        contentType: typeof metadata?.contentType === "string" ? metadata.contentType : "application/octet-stream",
      };
    },
    async get(key) {
      const { value, metadata } = await namespace.getWithMetadata(key, "arrayBuffer");
      if (!value) return null;
      return {
        body: new Response(value).body as ReadableStream,
        size: typeof metadata?.size === "number" ? metadata.size : value.byteLength,
        contentType: typeof metadata?.contentType === "string" ? metadata.contentType : "application/octet-stream",
      };
    },
  };
}

/** R2 when bound, else KV, else null (file features off). */
export function fileStore(env: { FILES?: unknown; UPLOADS?: unknown }): FileStore | null {
  if (env.FILES) return r2Store(env.FILES as R2Like);
  if (env.UPLOADS) return kvStore(env.UPLOADS as KVLike);
  return null;
}
