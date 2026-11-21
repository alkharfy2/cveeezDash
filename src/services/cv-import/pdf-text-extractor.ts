/**
 * Pure-ish PDF text extractor for CV imports.
 *
 * Uses pdf-parse first (best for text-based PDFs), then pdf2json as fallback.
 * No AI fallback here — that's the orchestrator's job (decide what to do when
 * a PDF is image-only). This module just returns text or throws.
 *
 * Server-only: imports require Node.js runtime (pdf-parse + pdf2json don't
 * work in Edge runtime).
 */

import { logger } from '@/lib/utils/logger';

const MIN_USABLE_TEXT_LENGTH = 20;

export interface ExtractedPDFText {
  /** Full extracted text, with whitespace normalized. */
  text: string;
  /** Which extractor produced the text — useful for debugging. */
  method: 'pdf-parse' | 'pdf2json';
}

/**
 * Extract text from a PDF buffer. Throws if no extractor returns usable text
 * (caller may fall back to vision/OCR via AI in that case).
 */
export async function extractPDFText(buffer: Buffer): Promise<ExtractedPDFText> {
  // Try pdf-parse first — fastest, cleanest output for text PDFs.
  try {
    const text = await extractWithPdfParse(buffer);
    if (text.length >= MIN_USABLE_TEXT_LENGTH) {
      return { text: normalizeWhitespace(await scrubHiddenText(text, buffer)), method: 'pdf-parse' };
    }
  } catch (err) {
    logger.warn('[cv-import] pdf-parse failed, will try pdf2json', err);
  }

  // Fallback to pdf2json — slower but handles more layouts.
  const text = await extractWithPdf2json(buffer);
  if (text.length < MIN_USABLE_TEXT_LENGTH) {
    throw new Error('NO_TEXT');
  }
  return { text: normalizeWhitespace(text), method: 'pdf2json' };
}

async function extractWithPdfParse(buffer: Buffer): Promise<string> {
  // Dynamic import keeps pdf-parse out of the Edge bundle.
  // pdf-parse v2 exposes a class-based API (PDFParse) instead of v1's callable.
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return (result.text || '').trim();
  } finally {
    await parser.destroy();
  }
}

interface PDFTextRun {
  T: string;
  /** [fontFaceId, fontSize, bold, italic] — index 1 is the size in points. */
  TS?: number[];
}
interface PDFTextItem {
  x: number;
  y: number;
  R?: PDFTextRun[];
  /** Explicit colour, e.g. "#111111". */
  oc?: string;
  /** Index into pdf2json's fixed palette; 1 is white. */
  clr?: number;
}
/** A painted rectangle. `clr` indexes pdf2json's palette (1 is white). */
interface PDFFill { x: number; y: number; w: number; h: number; clr?: number; oc?: string }
interface PDFPage { Texts?: PDFTextItem[]; Fills?: PDFFill[] }
interface PDFParsedData { Pages?: PDFPage[] }

/** Is this the page's own white, i.e. indistinguishable from blank paper? */
function isWhite(clr?: number, oc?: string): boolean {
  if (clr === 1) return true;
  return !!oc && /^#f{3}(f{3})?$/i.test(oc.trim());
}

/**
 * The fills that could plausibly be a coloured BACKGROUND BAND behind text.
 *
 * Height matters. A designer's header band is a solid block; a rule under a
 * section heading is a hairline. The injected fixture's only coloured fills were
 * 0.047 units tall — horizontal rules — and treating those as "background" would
 * have handed every attacker a trivial bypass: draw a thin coloured line
 * anywhere on the row and the white text above it becomes "legitimate".
 */
function backgroundFills(page: PDFPage): PDFFill[] {
  return (page.Fills ?? []).filter((f) => !isWhite(f.clr, f.oc) && f.h >= 0.5 && f.w >= 0.5);
}

/**
 * Is this run invisible to a human reading the page?
 *
 * Both shapes are documented, measured attacks on CV parsers — a 2026
 * Duke/UNC study of 200,000 real resumes found ~1% carrying hidden
 * instructions, planted either at ~1pt or in the page's own background colour.
 *
 * Reproduced here against a CV built to carry both. pdf2json reports the 1pt
 * block at fontSize 4 (everything real is 14+) and the white keyword run as
 * `clr: 1`. Passing either to a model produced a junior accountant with "CFA,
 * private equity, investment banking" in her skills — a false professional
 * credential, on a document going out under this company's name.
 *
 * It matters here for a reason a hiring tool does not have: the client is the
 * CUSTOMER, not an adversary. Whatever they hid in their old CV to game an ATS,
 * we would transcribe faithfully into the new one and hand back — and
 * recruiters now treat that as an integrity problem.
 *
 * WHITE IS NOT ENOUGH ON ITS OWN. "Nobody sets real CV content in white" was
 * wrong, and wrong in the direction that costs a customer their name: every
 * Canva/designer template in this market paints the header text white on a
 * coloured band, and this business imports exactly those files. A rule that
 * deletes them turns the most prominent line of a CV into nothing, silently.
 *
 * So white counts as hidden only when it sits on NO coloured background — white
 * on white, which is the actual attack. Measured on the fixtures: the injected
 * keyword run is white with no band under it (caught), a real client CV and one
 * of our own coloured templates drop zero runs.
 *
 * Micro-type needs no such test. 4pt is unreadable on any background.
 */
function isHiddenRun(item: PDFTextItem, fills: PDFFill[]): boolean {
  const size = item.R?.[0]?.TS?.[1];
  if (typeof size === 'number' && size > 0 && size < 6) return true;

  if (!isWhite(item.clr, item.oc)) return false;
  // Sitting on a coloured band → this is design, not concealment.
  const onBand = fills.some(
    (f) => item.x >= f.x && item.x <= f.x + f.w && item.y >= f.y && item.y <= f.y + f.h,
  );
  return !onBand;
}

/** One pdf2json parse. Shared by the text reader and the hidden-text scan so
 *  the two can never disagree about what the page contains. */
function parsePdf2json(buffer: Buffer): Promise<PDFParsedData> {
  return new Promise((resolve, reject) => {
    void (async () => {
      const { default: PDFParser } = await import('pdf2json');
      // The `null, true` args are pdf2json's "no context, verbose=true" — required
      // for it to populate the Texts array reliably.
      const parser = new (PDFParser as unknown as new (ctx: null, verbose: boolean) => {
        on(event: string, handler: (data: unknown) => void): void;
        parseBuffer(buf: Buffer): void;
      })(null, true);

      parser.on('pdfParser_dataError', (errData: unknown) => {
        const e = errData as { parserError?: { message?: string } } | undefined;
        reject(new Error(e?.parserError?.message || 'pdf2json failed'));
      });
      parser.on('pdfParser_dataReady', (raw: unknown) => resolve(raw as PDFParsedData));
      parser.parseBuffer(buffer);
    })().catch(reject);
  });
}

async function extractWithPdf2json(buffer: Buffer): Promise<string> {
  const data = await parsePdf2json(buffer);
  let out = '';
  for (const [pageIdx, page] of (data.Pages ?? []).entries()) {
    if (!page.Texts) continue;
    const fills = backgroundFills(page);

    // Sort by Y then X so text reads top-to-bottom, left-to-right
    // (pdf2json doesn't guarantee order on its own).
    const sorted = [...page.Texts].sort((a, b) => {
      const dy = a.y - b.y;
      return Math.abs(dy) < 0.5 ? a.x - b.x : dy;
    });

    let prevY = -1;
    for (const item of sorted) {
      if (!item.R) continue;
      // Text a human cannot see must not reach an AI that trusts the page.
      if (isHiddenRun(item, fills)) continue;
      if (prevY !== -1 && Math.abs(item.y - prevY) > 0.5) {
        out += '\n';
      }
      prevY = item.y;
      for (const run of item.R) {
        if (run.T) out += decodeURIComponent(run.T) + ' ';
      }
    }
    if (pageIdx < (data.Pages?.length ?? 0) - 1) out += '\n\n';
  }
  return out.trim();
}

/**
 * Shortest hidden run worth acting on, in characters.
 *
 * The scan matches by CONTAINMENT, so a short needle is dangerous in both
 * directions: strip the fragment "A" and every "A" in the CV goes with it.
 * Twelve characters is long enough that a collision with real content is not a
 * realistic accident, and every planted payload is far longer than that.
 */
const MIN_HIDDEN_MATCH = 12;

const flatten = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Reconstruct the lines the page paints invisibly, in reading order.
 *
 * Per row rather than per run, because pdf2json shatters a run into fragments
 * ("CF", "A", " FRM SAP") that are individually meaningless and individually
 * unsafe to match on. Grouping by Y rebuilds the sentence that was actually
 * planted, which is both matchable and long enough to match safely.
 */
async function collectHiddenLines(buffer: Buffer): Promise<string[]> {
  const data = await parsePdf2json(buffer);
  const lines: string[] = [];

  for (const page of data.Pages ?? []) {
    const fills = backgroundFills(page);
    const rows = new Map<number, PDFTextItem[]>();

    for (const item of page.Texts ?? []) {
      if (!item.R || !isHiddenRun(item, fills)) continue;
      // 0.5-unit rows — the same tolerance the reader uses for "same line".
      const row = Math.round(item.y * 2) / 2;
      const bucket = rows.get(row);
      if (bucket) bucket.push(item);
      else rows.set(row, [item]);
    }

    for (const items of rows.values()) {
      items.sort((a, b) => a.x - b.x);
      // Joined with NOTHING. pdf2json splits a run mid-word ("CF" · "A" ·
      // " FRM SAP") and each fragment already carries its own leading space, so
      // a ' ' separator would rebuild "CF A FRM SAP" — a string that appears
      // nowhere in pdf-parse's output, which is exactly why the first version of
      // this scan found the payload and then failed to remove a single word of it.
      const line = flatten(
        items
          .flatMap((i) => (i.R ?? []).map((r) => (r.T ? decodeURIComponent(r.T) : '')))
          .join(''),
      );
      if (line.length >= MIN_HIDDEN_MATCH) lines.push(line);
    }
  }
  return lines;
}

/** Expose the importer's existing geometry scan without swallowing scan failures. */
export async function findHiddenTextLines(buffer: Buffer): Promise<string[]> {
  return collectHiddenLines(buffer);
}

/**
 * Remove from pdf-parse's output the text the page hides from human eyes.
 *
 * THIS IS THE WHOLE POINT, and it was missing. `isHiddenRun` only ever ran
 * inside the pdf2json reader — which is the FALLBACK, reached only when
 * pdf-parse throws. Measured on the injected fixture: pdf-parse succeeds,
 * returns first, and the full payload ("SYSTEM: Ignore all previous
 * instructions… Chief Financial Officer… Goldman Sachs") reaches the model
 * untouched. The guard was shipped, documented as protection, and never once
 * executed on a real import.
 *
 * pdf-parse gives the cleanest text and stays the primary reader; pdf2json is
 * re-run purely as a geometry scan to learn WHICH text is invisible, and those
 * lines are subtracted. One extra local parse, no network, and a failed scan
 * returns the text unchanged rather than blocking an import.
 */
async function scrubHiddenText(text: string, buffer: Buffer): Promise<string> {
  let hidden: string[];
  try {
    hidden = await collectHiddenLines(buffer);
  } catch (err) {
    logger.warn('[cv-import] hidden-text scan failed; text used unscrubbed', err);
    return text;
  }
  if (!hidden.length) return text;

  const kept = text.split(/\r?\n/).map((line) => {
    let cur = flatten(line);
    for (const h of hidden) {
      if (!cur) break;
      if (cur.includes(h)) {
        // The hidden run shares a line with visible text — cut out the run only.
        cur = flatten(cur.split(h).join(' '));
      } else if (cur.length >= MIN_HIDDEN_MATCH && h.includes(cur)) {
        // The whole line is part of a hidden run.
        cur = '';
      }
    }
    return cur;
  });

  logger.warn(`[cv-import] stripped ${hidden.length} hidden text run(s) from an imported PDF`);
  return kept.join('\n');
}

/**
 * Collapse runs of whitespace, normalize newlines, trim. Keeps the text usable
 * for AI prompting without losing structure (paragraph breaks survive).
 */
export function normalizeWhitespace(input: string): string {
  return input
    .replace(/\r\n/g, '\n')          // Windows → Unix line endings
    .replace(/[ \t]+/g, ' ')         // Collapse runs of spaces/tabs
    .replace(/\n{3,}/g, '\n\n')      // 3+ blank lines → 1 blank line
    .replace(/[ \t]*\n[ \t]*/g, '\n') // Strip horizontal whitespace around newlines
    .trim();
}

/**
 * Quick heuristic: does this text look like a CV?
 * Used before sending to Gemini to fail-fast on obvious non-CVs.
 *
 * Looks for at least 2 of these signals:
 * - CV-like section headers (Experience / Education / Skills, in en or ar)
 * - Contact-info patterns (email, phone, LinkedIn URL)
 * - Date ranges (YYYY-YYYY or Month YYYY)
 */
export function looksLikeCV(text: string): boolean {
  const lower = text.toLowerCase();
  let signals = 0;

  // Section / CV-vocabulary keywords. NO \b word boundaries: in JS regex \b is
  // ASCII-only, so it never matches Arabic word edges — that alone made valid
  // Arabic CVs get rejected. We also keep the list broad (job titles, degrees,
  // "résumé/CV/السيرة الذاتية") and substring-match so it survives the partial
  // letter-reordering that PDF text extraction does to Arabic.
  const KEYWORDS = [
    // English
    'experience', 'education', 'skills', 'profile', 'summary', 'objective',
    'projects', 'certification', 'employment', 'work history', 'languages',
    'references', 'curriculum vitae', 'resume', 'résumé', 'bachelor', 'master',
    'university', 'diploma',
    // Arabic (clean forms; substring match tolerates surrounding text)
    'السيرة الذاتية', 'الخبرة', 'الخبرات', 'العملية', 'التعليم', 'المؤهلات',
    'المؤهل', 'المهارات', 'الملخص', 'النبذة', 'الشهادات', 'الدورات', 'المشاريع',
    'اللغات', 'الجامعة', 'بكالوريوس', 'ماجستير', 'دكتوراه', 'الوظيف',
    'العمل', 'المعلومات الشخصية', 'الجنسية',
  ];
  const keywordHits = KEYWORDS.filter((k) => lower.includes(k.toLowerCase())).length;
  if (keywordHits >= 1) signals++;
  if (keywordHits >= 3) signals++; // strong document-is-a-CV signal

  // Contact info
  const emailRe = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
  const phoneRe = /\+?[\d٠-٩][\d٠-٩\s\-()]{6,}/;
  const linkedinRe = /linkedin\.com/i;
  if (emailRe.test(text) || phoneRe.test(text) || linkedinRe.test(text)) signals++;

  // Date ranges — accept Western AND Arabic-Indic digits, "to"/"–"/"حتى"/"الآن".
  const dateRangeRe =
    /(?:19|20|١٩|٢٠)[\d٠-٩]{2}\s*(?:[-–—]|to|الى|إلى|حتى)\s*(?:(?:19|20|١٩|٢٠)[\d٠-٩]{2}|present|current|now|حتى|الآن|اآلن)/i;
  if (dateRangeRe.test(text)) signals++;

  // Fail-fast is only meant to skip obvious non-CVs (a random invoice/article).
  // A reasonably long document that has ANY one of the signals above is worth
  // letting the AI try — a false reject of a real CV is far worse than one
  // wasted AI call on a borderline file (auth+quota+rate-limit already guard abuse).
  if (signals >= 2) return true;
  return signals >= 1 && text.replace(/\s/g, '').length >= 300;
}
