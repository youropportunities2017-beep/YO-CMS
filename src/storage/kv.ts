import { env } from "cloudflare:workers";
import { EmDashStorageError, type Storage } from "emdash";
const MAX = 10 * 1024 * 1024;
type Meta = { contentType: string; size: number; modified: number };
export function createStorage(config: Record<string, unknown>): Storage {
  const kv = (env as unknown as Record<string, KVNamespace>)[String(config.binding)];
  if (!kv) throw new EmDashStorageError("YO_MEDIA binding missing", "BINDING_NOT_FOUND");
  const url = (key: string) => "/_emdash/api/media/file/" + key;
  return {
    getPublicUrl: url,
    async upload({key, body, contentType}) {
      const parts: Uint8Array[] = [];
      let size = 0;
      if (body instanceof Uint8Array) {
        size = body.byteLength;
        parts.push(body);
      } else {
        const reader = body.getReader();
        try {
          for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX) { await reader.cancel(); throw new EmDashStorageError("Maximum file size is 10 MiB", "UPLOAD_FAILED"); }
            parts.push(value);
          }
        } finally { reader.releaseLock(); }
      }
      if (size > MAX) throw new EmDashStorageError("Maximum file size is 10 MiB", "UPLOAD_FAILED");
      const bytes = new Uint8Array(size);
      let pos = 0;
      for (const part of parts) { bytes.set(part, pos); pos += part.byteLength; }
      await kv.put(key, bytes.buffer, {metadata: {contentType, size, modified: Date.now()}});
      return {key, url: url(key), size};
    },
    async download(key) {
      const {value, metadata} = await kv.getWithMetadata<Meta>(key, "stream");
      if (!value || !metadata) throw new EmDashStorageError("File not found", "NOT_FOUND");
      return {body: value, contentType: metadata.contentType, size: metadata.size, lastModified: new Date(metadata.modified)};
    },
    async delete(key) { await kv.delete(key); },
    async exists(key) { return (await kv.getWithMetadata<Meta>(key, "stream")).value !== null; },
    async list(options = {}) {
      const result = await kv.list<Meta>({prefix: options.prefix, limit: options.limit, cursor: options.cursor});
      return {files: result.keys.map(k => ({key: k.name, size: k.metadata?.size ?? 0, lastModified: new Date(k.metadata?.modified ?? 0)})), nextCursor: result.list_complete ? undefined : result.cursor};
    },
    async getSignedUploadUrl() { throw new EmDashStorageError("Upload through the Worker", "NOT_SUPPORTED"); }
  };
}
