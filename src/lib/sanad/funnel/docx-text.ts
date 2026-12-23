import { inflateRawSync } from 'node:zlib';
import { FUNNEL_LIMITS } from './types';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const isDocx = (mimeType: string | null | undefined): boolean => mimeType?.split(';', 1)[0].trim().toLowerCase() === DOCX_MIME;

/** The text and the page header, where many templates put the name and the phone. Pictures, fonts and styles are never opened. */
const PARTS = /^word\/(?:document|header)\d*\.xml$/u;
/** Unpacked, all parts together: a long CV is under 1 MB, and a zip bomb stops here. */
const MAX_XML_BYTES = 4 * 1024 * 1024;
/** The readers cut at maxCvTextChars and note that they did; this only bounds what they are handed. */
const MAX_TEXT_CHARS = FUNNEL_LIMITS.maxCvTextChars * 4;

function xmlParts(zip: Buffer): Map<string, string> {
  const parts = new Map<string, string>(), end = zip.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  let at = end < 0 ? zip.length : zip.readUInt32LE(end + 16), left = MAX_XML_BYTES;
  while (at < end && zip.readUInt32LE(at) === 0x02014b50) {
    const nameBytes = zip.readUInt16LE(at + 28), name = zip.toString('utf8', at + 46, at + 46 + nameBytes);
    if (PARTS.test(name)) {
      const local = zip.readUInt32LE(at + 42), start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const packed = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      // The sizes written in the zip are the sender's claim: the cap is on what really comes out.
      const xml = zip.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed, { maxOutputLength: left });
      left -= xml.length;
      if (left <= 0) throw new Error('docx too large');
      parts.set(name, xml.toString('utf8'));
    }
    at += 46 + nameBytes + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return parts;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string): string => text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/giu, (_, hex, dec, name) =>
  name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)));

/** What a reader sees, one paragraph or table cell per line. One pass over the tags, so no input can make it slow. */
function visibleText(xml: string): string {
  let out = '', skipped = 0, hidden = false;
  for (const piece of xml.split('<')) {
    const tag = /^\/?[\w:]*/u.exec(piece)![0], close = piece.indexOf('>'), empty = piece[close - 1] === '/';
    // A text box is written twice (the second copy is for old versions of Word), and so is moved text.
    if (tag === 'mc:Fallback' || tag === 'w:moveFrom') skipped += empty ? 0 : 1;
    else if (tag === '/mc:Fallback' || tag === '/w:moveFrom') skipped = Math.max(0, skipped - 1);
    else if (skipped) continue;
    else if (tag === 'w:r') hidden = false;
    // Like the invisible ink of a PDF (cv-input.ts): nobody who opens the file sees it.
    else if (tag === 'w:vanish') hidden = !/w:val="(?:0|false|off)"/u.test(piece);
    else if (tag === 'w:t') out += hidden || empty ? '' : piece.slice(close + 1);
    else if (tag === 'w:tab') out += /w:pos=/u.test(piece) ? '' : '\t';
    else if (tag === 'w:noBreakHyphen') out += '-';
    else if (tag === 'w:br' || tag === 'w:cr' || tag === '/w:p' || tag === 'w:txbxContent') out += '\n';
  }
  return decode(out).replace(/\n{3,}/gu, '\n\n').trim();
}

/**
 * The text of a Word CV, or null: not a real .docx, damaged, too large, or without text (a scan pasted into Word).
 * Not mammoth: its XML parser needs minutes for a crafted 1 MB file and blocks the whole server meanwhile, which no timeout can stop.
 */
export function docxText(bytes: Uint8Array): string | null {
  try {
    const parts = [...xmlParts(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))]
      .sort(([a], [b]) => Number(b.startsWith('word/header')) - Number(a.startsWith('word/header')));
    // Word keeps a header for the first, odd and even pages: usually the same text.
    const text = [...new Set(parts.map(([, xml]) => visibleText(xml)))].filter(Boolean).join('\n');
    return text.length < FUNNEL_LIMITS.minCvTextChars ? null : text.slice(0, MAX_TEXT_CHARS);
  } catch { return null; }
}
