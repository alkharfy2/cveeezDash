function matches(bytes: Uint8Array, offset: number, text: string): boolean {
  return [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

function opusBound(bytes: Uint8Array, view: DataView): number | null {
  let offset = 0;
  let serial: number | undefined;
  let preSkip = 0;
  let granule = 0;
  const streams = new Map<number, { ended: boolean; continued: boolean; sequence: number }>();
  while (offset < bytes.length) {
    if (offset + 27 > bytes.length || !matches(bytes, offset, 'OggS') || bytes[offset + 4] !== 0) return null;
    const flags = bytes[offset + 5];
    if (flags & ~7) return null;
    const dataOffset = offset + 27 + bytes[offset + 26];
    if (dataOffset > bytes.length) return null;
    let end = dataOffset;
    let firstPacketSize = 0;
    let firstPacketComplete = false;
    for (let segment = offset + 27; segment < dataOffset; segment++) {
      const size = bytes[segment];
      end += size;
      if (!firstPacketComplete) {
        firstPacketSize += size;
        firstPacketComplete = size < 255;
      }
    }
    if (end > bytes.length) return null;
    const pageSerial = view.getUint32(offset + 14, true);
    const sequence = view.getUint32(offset + 18, true);
    const previous = streams.get(pageSerial);
    if (!previous) {
      // A new stream after the first one ends is chained audio, whose duration is not bounded here.
      if (!(flags & 2) || (flags & 1) || sequence !== 0 || (serial !== undefined && streams.get(serial)?.ended)) return null;
    } else if (previous.ended || (flags & 2) || Boolean(flags & 1) !== previous.continued
      || sequence !== ((previous.sequence + 1) >>> 0)) return null;
    const continued = dataOffset > offset + 27 ? bytes[dataOffset - 1] === 255 : previous?.continued ?? false;
    if ((flags & 4) && continued) return null;
    streams.set(pageSerial, { ended: Boolean(flags & 4), continued, sequence });
    if (serial === undefined) {
      // Only the first packet of the first BOS page can identify this as Opus.
      if (!firstPacketComplete || firstPacketSize < 19 || !matches(bytes, dataOffset, 'OpusHead')) return null;
      serial = pageSerial;
      preSkip = view.getUint16(dataOffset + 10, true);
    }
    if (pageSerial === serial) granule = Number(view.getBigUint64(offset + 6, true));
    offset = end;
  }
  // Campaign 2026-12-22: WhatsApp voice notes end on a complete page without the end-of-stream flag, so every real note
  // got «التسجيل ده مش بيفتح عندي». The last page's sample count still bounds the audio when no packet is left open; the
  // loop above already rejects a truncated page.
  const last = serial === undefined ? undefined : streams.get(serial);
  if (!last || last.continued || (!last.ended && last.sequence < 2) || !Number.isSafeInteger(granule) || granule < preSkip) return null;
  return Math.ceil((granule - preSkip) / 48_000) + 1;
}

function wavBound(bytes: Uint8Array, view: DataView): number | null {
  if (bytes.length < 12 || !matches(bytes, 0, 'RIFF') || !matches(bytes, 8, 'WAVE')) return null;
  const end = view.getUint32(4, true) + 8;
  if (end !== bytes.length) return null;
  let byteRate: number | undefined;
  let dataSize: number | undefined;
  let offset = 12;
  while (offset < end) {
    if (offset + 8 > end) return null;
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    const next = body + size + (size % 2);
    if (next > end) return null;
    if (matches(bytes, offset, 'fmt ')) {
      if (size < 16 || byteRate !== undefined) return null;
      const audioFormat = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const sampleRate = view.getUint32(body + 4, true);
      byteRate = view.getUint32(body + 8, true);
      const blockAlign = view.getUint16(body + 12, true);
      const bitsPerSample = view.getUint16(body + 14, true);
      if (audioFormat !== 1 || channels < 1 || channels > 8 || sampleRate < 1 || sampleRate > 384_000
        || ![8, 16, 24, 32].includes(bitsPerSample) || blockAlign !== channels * bitsPerSample / 8
        || byteRate !== sampleRate * blockAlign) return null;
    } else if (matches(bytes, offset, 'data')) {
      if (dataSize !== undefined) return null;
      dataSize = size;
    }
    offset = next;
  }
  if (!byteRate || dataSize === undefined) return null;
  return Math.ceil(dataSize / byteRate) + 1;
}

/** Only container sample counts and validated PCM WAV byte rates can bound audio spend. */
export function audioDurationBoundSeconds(bytes: Uint8Array, mimeType: string): number | null {
  const mime = mimeType.split(';', 1)[0].trim().toLowerCase();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'audio/ogg') return opusBound(bytes, view);
  if (['audio/wav', 'audio/x-wav', 'audio/wave'].includes(mime)) return wavBound(bytes, view);
  return null;
}
