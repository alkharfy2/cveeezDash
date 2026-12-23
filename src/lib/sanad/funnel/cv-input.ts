import { extractPDFText, findHiddenTextLines } from '@/services/cv-import/pdf-text-extractor';
import { audioDurationBoundSeconds } from '../llm/audio-duration';
import { docxText, isDocx } from './docx-text';
import type { FunnelInput, FunnelState, InboundKind } from './types';

export function classifyFile(mimeType: string): InboundKind {
  const mime = mimeType.split(';', 1)[0].trim().toLowerCase();
  // A Word CV takes the PDF's path (consent, storage, limits); only `prepareCvInput` reads it differently.
  if (mime === 'application/pdf' || isDocx(mime)) return 'pdf';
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
  // Word stores no page count: 1 = readable. Local like the PDF's count, no AI before the consent.
  if (isDocx(input.mimeType)) return { kind, pages: docxText(input.bytes) === null ? null : 1 };
  if (kind === 'pdf') return { kind, pages: await readPdfPages(input.bytes) };
  if (kind === 'voice') {
    try { return { kind, durationBoundSec: audioDurationBoundSeconds(input.bytes, input.mimeType) }; }
    catch { return { kind, durationBoundSec: null }; }
  }
  return { kind };
}

/** At the offer a PDF is taken for the transfer receipt. A Word file never is: it goes to the team as an attachment, as before. */
export function wordIsNoReceipt(input: FunnelInput, state: Pick<FunnelState, 'stage' | 'pendingControl'>): FunnelInput {
  // A question about a STOP or an erasure only covers the step they are on, and a file that could not be downloaded is still a Word file.
  const stage = state.stage === 'confirming_control' ? state.pendingControl?.resumeStage ?? state.stage : state.stage;
  return input.kind === 'inbound' && input.message.kind === 'pdf' && isDocx(input.message.file?.mimeType ?? input.message.mimeType) && ['paywall', 'stopped'].includes(stage)
    ? { ...input, message: { ...input.message, kind: 'file' } } : input;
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
