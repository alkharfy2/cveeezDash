export interface SanadBlobStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

export function memoryBlobStore() {
  const contents = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const calls = {
    put: [] as { key: string; bytes: Uint8Array; contentType: string }[],
    get: [] as string[],
    delete: [] as string[],
  };
  return {
    contents,
    calls,
    async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
      calls.put.push({ key, bytes: Uint8Array.from(bytes), contentType });
      contents.set(key, { bytes: Uint8Array.from(bytes), contentType });
    },
    async get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
      calls.get.push(key);
      const blob = contents.get(key);
      return blob ? { bytes: Uint8Array.from(blob.bytes), contentType: blob.contentType } : null;
    },
    async delete(key: string): Promise<void> {
      calls.delete.push(key);
      contents.delete(key);
    },
  } satisfies SanadBlobStore & { contents: typeof contents; calls: typeof calls };
}
