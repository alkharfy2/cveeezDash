import type { checkCvPdf } from '../sanad/cv/pdf-gate';
/** Tiny emulator PDFs do not contain real fixture text. Never start PDF engines in these suites. */
export const passingReviewGate: typeof checkCvPdf = async () => ({ ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10,
  warnings: [], disagreement: false, engines: {
    pdfjs: { ok: true, pages: 1, problems: [], missing: [], extra: [], minFontPt: 10, warnings: [] },
    poppler: { ok: true, pages: 1, problems: [], missing: [], extra: [], engine: 'poppler', version: 'fixture' },
  } });
