import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeVerbatim } from './verbatim';
import { checkPopplerPdf, type PopplerRunner, type PopplerResult, type PopplerProblem, type PopplerEnv } from './pdf-poppler';
import { sanadLog } from '../redact';
import { hasOffPageText } from './pdf-geometry';
export { presetLabels } from './labels';
export type { PopplerRunner } from './pdf-poppler';
export const DEFAULT_MIN_FONT_PT = 7.5;

export type PdfJsProblem = 'too_many_pages' | 'missing_text' | 'extra_text' | 'replacement_char'
  | 'font_too_small' | 'clipped' | 'unreadable';
export type PdfProblem = PdfJsProblem | PopplerProblem | `pdfjs:${PdfJsProblem}` | `poppler:${PopplerProblem}`
  | 'engine_disagreement' | 'page_count_mismatch';
export type PdfWarning = 'arabic_visual_text_layer';
export interface PdfJsResult {
  ok: boolean; pages: number; problems: PdfJsProblem[]; missing: string[]; extra: string[]; minFontPt: number | null;
  warnings: PdfWarning[];
}
export interface PdfGateResult extends Omit<PdfJsResult, 'problems'> {
  problems: PdfProblem[]; engines: { pdfjs: PdfJsResult; poppler: PopplerResult }; disagreement: boolean;
}
export interface PdfExpectation { strings: string[]; identifiers?: string[]; labels: string[]; maxPages: number; minFontPt?: number }
interface Token { text: string; id: number; scriptSplit?: boolean }
interface TextItem { str: string; dir: string; transform: number[]; width: number; height: number; fontName: string; hasEOL: boolean }
const scriptBoundary = /(?<=\p{Script=Arabic})(?=\p{Script=Latin})|(?<=\p{Script=Latin})(?=\p{Script=Arabic})/gu;
const words = (text: string) => normalizeVerbatim(text).replace(scriptBoundary, ' ').split(' ').filter(Boolean);
const hasScriptBoundary = (text: string) => words(text).length !== normalizeVerbatim(text).split(' ').filter(Boolean).length;
const hasArabic = (text: string) => /(?=\p{Script=Arabic})\p{L}/u.test(text.normalize('NFKC'));
const reverseChars = (text: string) => [...text].reverse().join('');
const presentationForms = /[\ufb50-\ufdff\ufe70-\ufeff]/u;
/**
 * A whitespace item with no advance is no visible word break. Debian Chromium 156 (production) draws Arabic tashkeel
 * as its own zero-width run placed just past the next letter («تنفيذيًا», «دُكّانة»); pdf.js then steps back and
 * inserts a fake space of ~0.00002 between the halves of one word, which failed real CVs closed (2026-11-30). Real
 * spaces measure ~2.6. Spacing carries no claim (poppler ignores it entirely); every letter is still matched.
 */
export const zeroAdvance = (item: { width: number }): boolean => Number.isFinite(item.width) && Math.abs(item.width) < 0.01;

type PdfTextLine = readonly Pick<TextItem, 'str'>[];
type PdfTextPage = readonly PdfTextLine[];
/** Text-only seam for pdf.js-like runs after line assembly; geometry remains mandatory in checkPdfJs. */
export function matchPdfJsText(rawPages: readonly PdfTextPage[],
  expect: Pick<PdfExpectation, 'strings' | 'labels'>) {
  const lines: Token[][] = [], pages: Token[][] = [];
  let nextId = 0;
  for (const page of rawPages) {
    const pageTokens: Token[] = [];
    for (const items of page) {
      const tokens = normalizeVerbatim(items.map(item => item.str).join('')).split(' ').filter(Boolean)
        .flatMap(word => words(word).map(text => ({ text, id: nextId++, scriptSplit: hasScriptBoundary(word) })));
      if (tokens.length) { lines.push(tokens); pageTokens.push(...tokens); }
    }
    pages.push(pageTokens);
  }
  const missing: string[] = [], warnings = new Set<PdfWarning>(), exactStrings = new Set<string>();
  const normal = lines.flat();
  // Reverse words per Arabic line, retaining token identities. Latin identifiers retain spelling.
  const reversed = lines.flatMap(line => line.some(t => /\p{Script=Arabic}/u.test(t.text)) ? [...line].reverse() : line);
  const candidates = [normal, reversed], used = new Set<number>();
  // Measured Chrome 158: SQLو Power BI مدختسي تانايب للحم. Reverse
  // directional runs, retaining the forward order inside each Latin run. Splitting
  // scripts first makes the conjunction its own RTL run, even without a space.
  const visualLines = lines.map(line => {
    const runs: Token[][] = [];
    for (const token of line) {
      if (/\p{Script=Latin}/u.test(token.text) && runs.at(-1)?.every(t => /\p{Script=Latin}/u.test(t.text)))
        runs[runs.length - 1].push(token);
      else runs.push([token]);
    }
    return runs.reverse().flat();
  });
  const consume = (text: string, exactOnly = false): boolean => {
    const needle = words(text);
    if (!needle.length) return true;
    // Independent proof for Poppler's duration-number exception: a complete contiguous
    // logical sequence or whole visual reversal, never the Arabic page-local inventory.
    const sequences = hasScriptBoundary(text) ? [...lines, ...visualLines]
      : pages.flatMap(tokens => /\p{Script=Latin}/u.test(text) ? [tokens] : [tokens, [...tokens].reverse()]);
    for (const sequence of sequences) for (let i = 0; i <= sequence.length - needle.length; i++) {
      if (needle.every((word, j) => {
        const token = sequence[i + j];
        return token && !used.has(token.id) && (token.text === word || (hasArabic(word) && reverseChars(token.text) === word));
      })) {
        const matched = sequence.slice(i, i + needle.length);
        if (matched.some((t, j) => t.text !== needle[j] || (j > 0 && t.id < matched[j - 1].id)))
          warnings.add('arabic_visual_text_layer');
        for (const token of matched) used.add(token.id);
        exactStrings.add(text);
        return true;
      }
    }
    if (exactOnly || hasScriptBoundary(text)) return false;
    if (hasArabic(text)) {
      // NFKC folds presentation glyphs before tokenisation. Chromium can mix logical
      // and visual words within one line, so match each Arabic token in either spelling.
      // Reserve distinct token identities and commit only a complete match on ONE page:
      // repeats still count, and failed phrases cannot consume part of another phrase.
      for (const tokens of pages) {
        const matched: Token[] = [];
        for (const word of needle) {
          const available = (t: Token) => !used.has(t.id) && !matched.includes(t);
          const token = tokens.find(t => available(t) && t.text === word)
            ?? (hasArabic(word) ? tokens.find(t => available(t) && reverseChars(t.text) === word) : undefined);
          if (!token) break;
          matched.push(token);
        }
        if (matched.length !== needle.length) continue;
        // Newly separated script tokens require the contiguous reconstruction above.
        if (matched.some(t => t.scriptSplit)) continue;
        if (matched.some((t, i) => t.text !== needle[i] || (i > 0 && t.id < matched[i - 1].id)))
          warnings.add('arabic_visual_text_layer');
        for (const token of matched) used.add(token.id);
        return true;
      }
      return false;
    }
    for (const tokens of candidates) for (let i = 0; i <= tokens.length - needle.length; i++) {
      if (needle.every((w, j) => tokens[i + j].text === w && !used.has(tokens[i + j].id))) {
        for (let j = 0; j < needle.length; j++) used.add(tokens[i + j].id);
        return true;
      }
    }
    return false;
  };
  // Reserve complete exact occurrences longest first, before loose inventory or
  // short numbers can steal a date's year (the regression also has an activity in 2023).
  // Production Chromium 156 (2026-11-30): three LTR words at x=190.219/214.299/239.451, widths
  // 17.248/23.395/23.211, were correctly extracted, but a longer mixed Arabic phrase took their middle
  // token instead of its own later occurrence. The Latin phrase then failed despite sufficient inventory. Reserving
  // the constrained sequence first only changes allocation: every token identity is still consumed once.
  const remaining = [...expect.strings].sort((a, b) => words(b).length - words(a).length)
    .filter(text => !consume(text, true));
  remaining.sort((a, b) => Number(hasArabic(a)) - Number(hasArabic(b)) || words(b).length - words(a).length);
  for (const text of remaining) if (!consume(text)) missing.push(text);
  for (const label of [...expect.labels].sort((a, b) => words(b).length - words(a).length)) consume(label);
  const extra = normal.filter(t => !used.has(t.id)).map(t => t.text);
  return { missing, extra, warnings: [...warnings], exactStrings, tokenCount: nextId };
}

/** Geometry and raw Unicode come directly from the pdf.js already installed with pdf-parse.
 * No private PDFParse.doc access, shelling out, remote font/CMAP URLs or network requests. */
async function checkPdfJs(pdf: Uint8Array, expect: PdfExpectation, exactStrings: Set<string>): Promise<PdfJsResult> {
  const result: PdfJsResult = { ok: false, pages: 0, problems: [], missing: [], extra: [], minFontPt: null, warnings: [] };
  const problems = new Set<PdfJsProblem>();
  const warnings = new Set<PdfWarning>();
  let document: import('pdfjs-dist').PDFDocumentProxy | undefined;
  let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined;
  try {
    const minFontPt = expect.minFontPt ?? DEFAULT_MIN_FONT_PT;
    if (!Number.isInteger(expect.maxPages) || expect.maxPages < 1 || !Number.isFinite(minFontPt)
      || minFontPt <= 0) throw new Error('Invalid PDF expectation');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // Not a static `createRequire` import: webpack parses it and compiles `.resolve` to `(void 0).resolve`, which threw
    // in production only and failed every render closed as `unreadable` (2026-11-24). Node's own module, as pdf.js does.
    const nodeRequire = process.getBuiltinModule('module').createRequire(join(process.cwd(), 'package.json'));
    const root = dirname(nodeRequire.resolve('pdfjs-dist/package.json'));
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(join(root, 'legacy/build/pdf.worker.mjs')).href;
    task = pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0, isEvalSupported: false, useWorkerFetch: false,
      disableFontFace: true, useSystemFonts: false, cMapUrl: join(root, 'cmaps').replace(/\\/g, '/') + '/',
      cMapPacked: true, standardFontDataUrl: join(root, 'standard_fonts').replace(/\\/g, '/') + '/' });
    document = await task.promise;
    result.pages = document.numPages;
    if (result.pages > expect.maxPages) problems.add('too_many_pages');
    const rawPages: { str: string }[][][] = [];
    let anyText = false;
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n), viewport = page.getViewport({ scale: 1 });
      if (await hasOffPageText(page, pdfjs)) problems.add('clipped');
      const content = await page.getTextContent({ disableNormalization: true });
      const visualGlyphs = content.items.some(item => 'str' in item && presentationForms.test(item.str));
      let line = '';
      const pageLines: { str: string }[][] = [];
      let lastY: number | undefined;
      // pdf.js may split a single word into several glyph runs. Preserve its explicit
      // spaces and concatenate runs before tokenising, rather than inventing word breaks.
      const flush = () => {
        if (line.trim()) pageLines.push([{ str: line }]);
        line = '';
      };
      for (const entry of content.items) {
        if (!('str' in entry)) continue;
        const item = entry as TextItem;
        if (presentationForms.test(item.str)) warnings.add('arabic_visual_text_layer');
        if (/\ufffd/u.test(item.str)) problems.add('replacement_char');
        if (!item.str.trim()) { if (!zeroAdvance(item)) line += item.str; if (item.hasEOL) flush(); continue; }
        anyText = true;
        if (!item.transform.every(Number.isFinite) || !Number.isFinite(item.width) || !Number.isFinite(item.height)) throw new Error('Invalid geometry');
        // Apply page rotation/UserUnit and the full text matrix, including skew/rotation.
        const m = pdfjs.Util.transform(viewport.transform, item.transform);
        const font = Math.hypot(m[2], m[3]);
        if (!(font > 0)) throw new Error('Invalid font size');
        result.minFontPt = Math.min(result.minFontPt ?? Infinity, font);
        if (font + 0.01 < minFontPt) problems.add('font_too_small');
        const style = content.styles[item.fontName];
        const ascent = style?.ascent ?? 0.8, descent = style?.descent ?? -0.2;
        const xAxis = Math.hypot(m[0], m[1]);
        if (!(xAxis > 0)) throw new Error('Invalid text box');
        const sourceAxis = Math.hypot(item.transform[0], item.transform[1]);
        if (!(sourceAxis > 0)) throw new Error('Invalid text box');
        const width = item.width * xAxis / sourceAxis;
        const dx = m[0] / xAxis * width, dy = m[1] / xAxis * width;
        const corners = [ascent, descent].flatMap(a => [[m[4] + m[2] * a, m[5] + m[3] * a],
          [m[4] + dx + m[2] * a, m[5] + dy + m[3] * a]]);
        // Half a point tolerates floating point/metric rounding, not a clipped glyph.
        if (corners.some(([x, y]) => x < -0.5 || y < -0.5 || x > viewport.width + 0.5 || y > viewport.height + 0.5)) problems.add('clipped');
        if (lastY !== undefined && Math.abs(m[5] - lastY) > Math.max(2, font / 2)) flush();
        // pdf.js applies bidi separately to each run: presentation glyphs remain
        // visual, but base-letter runs such as "را" become logical. Restore those
        // explicitly RTL runs to visual spelling before joining adjacent glyphs.
        // This avoids hybrid tokens ("تعجرا" for راجعت); matching still accepts
        // only whole tokens as-is/reversed, with no letter permutations or stemming.
        line += visualGlyphs && item.dir === 'rtl'
          ? item.str.replace(/(?:(?=\p{Script=Arabic})[\p{L}\p{M}])+/gu, reverseChars) : item.str;
        lastY = m[5];
        if (item.hasEOL) flush();
      }
      flush(); rawPages.push(pageLines); page.cleanup();
    }
    if (!anyText) problems.add('unreadable');
    const matched = matchPdfJsText(rawPages, expect);
    result.missing = matched.missing; result.extra = matched.extra;
    for (const warning of matched.warnings) warnings.add(warning);
    for (const text of matched.exactStrings) exactStrings.add(text);
    if (!matched.tokenCount) problems.add('unreadable');
    if (result.missing.length) problems.add('missing_text');
    if (result.extra.length) problems.add('extra_text');
  } catch { problems.add('unreadable'); }
  finally {
    try { if (document) await document.destroy(); else if (task) await task.destroy(); }
    catch { problems.add('unreadable'); }
  }
  result.problems = [...problems]; result.warnings = [...warnings]; result.ok = !result.problems.length;
  return result;
}

/** Preserve repeat counts without reporting the same finding twice. */
function diagnosticUnion(left: string[], right: string[]): string[] {
  const remaining = new Map<string, number>(), result = [...left];
  for (const value of left) remaining.set(value, (remaining.get(value) ?? 0) + 1);
  for (const value of right) {
    const count = remaining.get(value) ?? 0;
    if (count) remaining.set(value, count - 1); else result.push(value);
  }
  return result;
}

/** Both independent engines must pass. Only static diagnostic codes reach logs. */
export async function checkCvPdf(pdf: Uint8Array, expect: PdfExpectation,
  opts: { env?: PopplerEnv; poppler?: PopplerRunner } = {}): Promise<PdfGateResult> {
  const exactStrings = new Set<string>();
  const pdfjsCheck = checkPdfJs(pdf, expect, exactStrings);
  const [pdfjs, poppler] = await Promise.all([pdfjsCheck, checkPopplerPdf(pdf, expect, { ...opts,
    pdfjsExactStrings: pdfjsCheck.then(result => result.ok ? exactStrings : new Set<string>()) })]);
  const problems = new Set<PdfProblem>();
  for (const problem of pdfjs.problems) problems.add(poppler.problems.some(p => p === problem) ? problem : `pdfjs:${problem}`);
  for (const problem of poppler.problems) problems.add(pdfjs.problems.some(p => p === problem) ? problem : `poppler:${problem}`);
  const pageMismatch = pdfjs.pages !== poppler.pages;
  if (pageMismatch) problems.add('page_count_mismatch');
  if (pdfjs.ok !== poppler.ok) problems.add('engine_disagreement');
  const disagreement = pdfjs.ok !== poppler.ok || pageMismatch;
  if (disagreement) sanadLog.warn('pdf_gate', 'engine_disagreement', { codes: [...problems] });
  // Agreeing failures were silent, which hid a production-only false rejection (2026-11-30). Static codes and
  // counts only: missing/extra strings are customer text and never reach logs.
  else if (!pdfjs.ok) sanadLog.warn('pdf_gate', 'rejected', { codes: [...problems], pages: poppler.pages,
    missing: [pdfjs.missing.length, poppler.missing.length], extra: [pdfjs.extra.length, poppler.extra.length] });
  return { ok: pdfjs.ok && poppler.ok && !pageMismatch, pages: pageMismatch ? 0 : poppler.pages,
    problems: [...problems], missing: diagnosticUnion(pdfjs.missing, poppler.missing),
    extra: diagnosticUnion(pdfjs.extra, poppler.extra), minFontPt: pdfjs.minFontPt, warnings: pdfjs.warnings,
    engines: { pdfjs, poppler }, disagreement };
}
