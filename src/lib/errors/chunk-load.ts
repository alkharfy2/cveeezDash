const chunkMessage = /Loading chunk [\w-]+ failed|Loading CSS chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

export function isChunkLoadError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const error = err as { name?: unknown; message?: unknown };
  return error.name === 'ChunkLoadError'
    || (typeof error.message === 'string' && chunkMessage.test(error.message));
}
