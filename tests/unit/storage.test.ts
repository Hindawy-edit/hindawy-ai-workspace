import { describe, expect, it } from "vitest";
import { fileStore, kvStore, r2Store, MAX_STORED_BYTES } from "../../src/worker/storage";

function fakeR2() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    objects,
    async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes: value, contentType: options?.httpMetadata?.contentType ?? "application/octet-stream" });
    },
    async head(key: string) {
      const found = objects.get(key);
      if (!found) return null;
      return { size: found.bytes.byteLength, httpMetadata: { contentType: found.contentType } };
    },
    async get(key: string) {
      const found = objects.get(key);
      if (!found) return null;
      return {
        body: new Response(found.bytes).body as ReadableStream,
        size: found.bytes.byteLength,
        httpMetadata: { contentType: found.contentType },
      };
    },
  };
}

function fakeKV() {
  const values = new Map<string, { bytes: ArrayBuffer; metadata: Record<string, unknown> }>();
  return {
    values,
    async put(key: string, value: ArrayBuffer | Uint8Array, options?: { metadata?: Record<string, unknown> }) {
      const buffer = value instanceof Uint8Array ? value.slice().buffer : value;
      values.set(key, { bytes: buffer, metadata: options?.metadata ?? {} });
    },
    async getWithMetadata(key: string, _type: "arrayBuffer") {
      const found = values.get(key);
      if (!found) return { value: null, metadata: null };
      return { value: found.bytes, metadata: found.metadata };
    },
  };
}

describe("file storage backends", () => {
  it("prefers R2 when both bindings exist", () => {
    const store = fileStore({ FILES: fakeR2(), UPLOADS: fakeKV() });
    expect(store?.kind).toBe("r2");
  });

  it("falls back to KV when only KV is bound", () => {
    const store = fileStore({ UPLOADS: fakeKV() });
    expect(store?.kind).toBe("kv");
  });

  it("returns null when neither binding exists, so routes can answer 503", () => {
    expect(fileStore({})).toBeNull();
  });

  it("round-trips bytes and content type through R2", async () => {
    const bucket = fakeR2();
    const store = r2Store(bucket);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await store.put("k", bytes, "image/png");
    const head = await store.head("k");
    expect(head).toEqual({ size: 4, contentType: "image/png" });
    const got = await store.get("k");
    expect(got?.size).toBe(4);
    expect(got?.contentType).toBe("image/png");
    expect(new Uint8Array(await new Response(got!.body).arrayBuffer())).toEqual(bytes);
  });

  it("round-trips bytes and content type through KV", async () => {
    const namespace = fakeKV();
    const store = kvStore(namespace);
    const bytes = new Uint8Array([9, 8, 7]);
    await store.put("k", bytes, "image/webp");
    const head = await store.head("k");
    expect(head).toEqual({ size: 3, contentType: "image/webp" });
    const got = await store.get("k");
    expect(got?.size).toBe(3);
    expect(new Uint8Array(await new Response(got!.body).arrayBuffer())).toEqual(bytes);
  });

  it("reports a missing key as null on both backends", async () => {
    expect(await r2Store(fakeR2()).head("nope")).toBeNull();
    expect(await kvStore(fakeKV()).get("nope")).toBeNull();
  });

  it("refuses a KV value larger than the 25 MB cap", async () => {
    const store = kvStore(fakeKV());
    const tooBig = new Uint8Array(MAX_STORED_BYTES + 1);
    await expect(store.put("k", tooBig, "video/mp4")).rejects.toThrow("kv_value_too_large");
  });
});
