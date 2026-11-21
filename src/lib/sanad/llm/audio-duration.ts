const OGG_CAPTURE = [79, 103, 103, 83];
const OPUS_HEAD = [79, 112, 117, 115, 72, 101, 97, 100];

function matches(bytes: Uint8Array, offset: number, pattern: readonly number[]): boolean {
  return pattern.every((byte, index) => bytes[offset + index] === byte);
}

/** Bound quiet Opus recordings by their sample count instead of their compressed size. */
export function audioDurationBoundSeconds(bytes: Uint8Array, mimeType: string): number {
  const fallback = Math.ceil(bytes.byteLength * 8 / 1000);
  if (mimeType.split(';', 1)[0].trim().toLowerCase() !== 'audio/ogg') return fallback;

  let lastPage = -1;
  let preSkip = 0;
  let opus = false;
  for (let offset = 0; offset < bytes.length; offset++) {
    if (matches(bytes, offset, OGG_CAPTURE) && bytes[offset + 4] === 0) lastPage = offset;
    if (offset + 12 <= bytes.length && matches(bytes, offset, OPUS_HEAD)) {
      opus = true;
      preSkip = bytes[offset + 10] | (bytes[offset + 11] << 8);
    }
  }
  // Granules count 48 kHz samples only for Opus; Vorbis/FLAC-in-Ogg use their own rate,
  // so anything without an OpusHead keeps the conservative bytes bound.
  if (!opus || lastPage < 0 || lastPage + 27 > bytes.length) return fallback;
  const headerEnd = lastPage + 27 + bytes[lastPage + 26];
  if (headerEnd > bytes.length) return fallback;
  let pageEnd = headerEnd;
  for (let offset = lastPage + 27; offset < headerEnd; offset++) pageEnd += bytes[offset];
  if (pageEnd > bytes.length) return fallback;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const granule = Number(view.getBigUint64(lastPage + 6, true));
  // Negative sentinel positions and values beyond exact sample arithmetic are unusable.
  if (!Number.isSafeInteger(granule) || granule < preSkip) return fallback;
  return Math.ceil((granule - preSkip) / 48_000) + 1;
}
