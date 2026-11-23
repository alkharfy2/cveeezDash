import { extractPDFText } from '@/services/cv-import/pdf-text-extractor';
import type { SanadDataClass, SanadStructuredRequest } from '../llm/types';
import { FUNNEL_LIMITS, type CvPart } from './types';
import { pdfModelInput } from './cv-input';

/** Shared bounded multimodal intake; PDF verification is optional for profile-only extraction. */
export async function prepareCvInput(deps: { readFile(id: string): Promise<Uint8Array | null> }, parts: CvPart[],
  opts: { dataClass: SanadDataClass; sourceText?: boolean }) {
  const texts: string[] = [];
  const images: NonNullable<SanadStructuredRequest<unknown>['images']> = [];
  const documents: NonNullable<SanadStructuredRequest<unknown>['documents']> = [];
  let dataClass = opts.dataClass;
  const sourceTexts: string[] = [];
  const pdfTexts: string[] = [];
  let missingTextLayer = false;
  if (parts.filter((p) => p.kind === 'image').length > FUNNEL_LIMITS.maxPhotos || parts.filter((p) => p.kind === 'pdf').length > 1) {
    return { ok: false as const, error: 'precheck' as const };
  }
  if (parts.some(part => part.kind === 'pdf'
    && (part.pages === null || !Number.isInteger(part.pages) || part.pages < 1 || part.pages > FUNNEL_LIMITS.pdfMaxPages))) {
    return { ok: false as const, error: 'precheck' as const };
  }
  for (const part of parts) {
    if (part.kind === 'text' || part.kind === 'voice_transcript') { texts.push(part.text ?? ''); sourceTexts.push(part.text ?? ''); continue; }
    const bytes = part.fileId ? await deps.readFile(part.fileId) : null;
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > (part.kind === 'pdf' ? FUNNEL_LIMITS.pdfMaxBytes : FUNNEL_LIMITS.imageMaxBytes)) return { ok: false as const, error: 'precheck' as const };
    if (part.kind === 'image') {
      missingTextLayer = true;
      const mime = part.mimeType?.split(';', 1)[0].trim().toLowerCase();
      if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') return { ok: false as const, error: 'precheck' as const };
      images.push({ mimeType: mime, base64: Buffer.from(bytes).toString('base64') });
    } else {
      const input = await pdfModelInput(bytes);
      if (opts.sourceText) {
        try {
          const extracted = input.kind === 'text' ? input.text
            : (await extractPDFText(Buffer.from(Uint8Array.from(bytes).buffer))).text;
          if (extracted.trim()) { sourceTexts.push(extracted); pdfTexts.push(extracted); } else missingTextLayer = true;
        } catch { missingTextLayer = true; }
      }
      if (input.kind === 'unreadable') return { ok: false as const, error: 'precheck' as const };
      if (input.kind === 'document' && input.pages > FUNNEL_LIMITS.pdfMaxPages) return { ok: false as const, error: 'precheck' as const };
      if (input.kind === 'text') {
        texts.push(input.text);
        // Scrubbing removes the document block, but not its customer-data classification.
        dataClass = 'customer';
      }
      else documents.push({ mimeType: 'application/pdf', base64: Buffer.from(bytes).toString('base64'), pages: input.pages });
    }
  }
  return { ok: true as const, texts, images, documents, dataClass, sourceText: sourceTexts.join('\n'), pdfText: pdfTexts.join('\n'),
    hasText: sourceTexts.some(text => text.trim()), missingTextLayer };
}
