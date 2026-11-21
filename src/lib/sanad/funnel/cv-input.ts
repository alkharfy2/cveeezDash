import { extractPDFText, findHiddenTextLines } from '@/services/cv-import/pdf-text-extractor';
import { audioDurationBoundSeconds } from '../llm/audio-duration';
import type { InboundKind } from './types';

export function classifyFile(mimeType: string): InboundKind {
  const mime = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (mime === 'application/pdf') return 'pdf';
  if (['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return 'image';
  if (mime.startsWith('audio/')) return 'voice';
  return mime ? 'file' : 'other';
}

export async function readPdfPages(bytes: Uint8Array): Promise<number | null> {
  try {
    const { PDFParse } = await import('pdf-parse');
    // Own the data: PDF.js may transfer/detach its input buffer.
    const parser = new PDFParse({ data: Uint8Array.from(bytes) });
    try {
      const { total } = await parser.getInfo();
      return Number.isInteger(total) && total > 0 ? total : null;
    } finally {
      await parser.destroy();
    }
  } catch { return null; }
}

export async function prepareInboundFile(input: { bytes: Uint8Array; mimeType: string }): Promise<{
  kind: InboundKind; pages?: number | null; durationBoundSec?: number | null;
}> {
  const kind = classifyFile(input.mimeType);
  if (kind === 'pdf') return { kind, pages: await readPdfPages(input.bytes) };
  if (kind === 'voice') {
    try { return { kind, durationBoundSec: audioDurationBoundSeconds(input.bytes, input.mimeType) }; }
    catch { return { kind, durationBoundSec: null }; }
  }
  return { kind };
}

export async function pdfModelInput(bytes: Uint8Array): Promise<
  { kind: 'document'; pages: number } | { kind: 'text'; text: string } | { kind: 'unreadable' }
> {
  const pages = await readPdfPages(bytes);
  if (pages === null) return { kind: 'unreadable' };
  // pdf2json reads from the underlying buffer's start; avoid pooled Buffers with a nonzero offset.
  const buffer = Buffer.from(Uint8Array.from(bytes).buffer);
  let hidden: string[];
  try { hidden = await findHiddenTextLines(buffer); }
  catch { return { kind: 'document', pages }; }
  if (!hidden.length) return { kind: 'document', pages };
  try {
    const { text } = await extractPDFText(buffer);
    return text.trim() ? { kind: 'text', text } : { kind: 'unreadable' };
  } catch { return { kind: 'unreadable' }; }
}
