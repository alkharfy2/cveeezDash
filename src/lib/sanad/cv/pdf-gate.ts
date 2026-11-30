import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeVerbatim } from './verbatim';
import { checkPopplerPdf, type PopplerRunner, type PopplerResult, type PopplerProblem, type PopplerEnv } from './pdf-poppler';
import { sanadLog } from '../redact';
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
interface Token { text: string; id: number }
interface TextItem { str: string; dir: string; transform: number[]; width: number; height: number; fontName: string; hasEOL: boolean }
const words = (text: string) => normalizeVerbatim(text).split(' ').filter(Boolean);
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

/** pdf.js omits wholly off-page text from getTextContent. Check the public operator
 * stream too, so those discarded runs still produce `clipped`, not just missing text. */
async function hasOffPageText(page: import('pdfjs-dist').PDFPageProxy, pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs')): Promise<boolean> {
  const ops = await page.getOperatorList(), O = pdfjs.OPS, U = pdfjs.Util;
  const viewport = page.getViewport({ scale: 1 }), identity = () => [1, 0, 0, 1, 0, 0];
  let state = { ctm: identity(), tm: identity(), line: identity(), size: 12, hScale: 1, charSpace: 0, wordSpace: 0, leading: 0, rise: 0 };
  const stack: typeof state[] = [];
  const move = (x: number, y: number) => { state.line = U.transform(state.line, [1, 0, 0, 1, x, y]); state.tm = [...state.line]; };
  for (let i = 0; i < ops.fnArray.length; i++) {
    const op = ops.fnArray[i], args = ops.argsArray[i] as unknown[];
    if (op === O.save) stack.push(structuredClone(state));
    else if (op === O.restore) state = stack.pop() ?? state;
    else if (op === O.transform) state.ctm = U.transform(state.ctm, args as number[]);
    else if (op === O.beginText) { state.tm = identity(); state.line = identity(); }
    else if (op === O.setTextMatrix) { state.tm = [...args] as number[]; state.line = [...state.tm]; }
    else if (op === O.moveText || op === O.setLeadingMoveText) {
      if (op === O.setLeadingMoveText) state.leading = -Number(args[1]);
      move(Number(args[0]), Number(args[1]));
    } else if (op === O.nextLine) move(0, -state.leading);
    else if (op === O.setFont) state.size = Number(args[1]);
    else if (op === O.setHScale) state.hScale = Number(args[0]) / 100;
    else if (op === O.setCharSpacing) state.charSpace = Number(args[0]);
    else if (op === O.setWordSpacing) state.wordSpace = Number(args[0]);
    else if (op === O.setLeading) state.leading = Number(args[0]);
    else if (op === O.setTextRise) state.rise = Number(args[0]);
    else if (op === O.showText || op === O.showSpacedText || op === O.nextLineShowText || op === O.nextLineSetSpacingShowText) {
      if (op === O.nextLineShowText || op === O.nextLineSetSpacingShowText) move(0, -state.leading);
      if (op === O.nextLineSetSpacingShowText) { state.wordSpace = Number(args[0]); state.charSpace = Number(args[1]); }
      const glyphs = args[op === O.nextLineSetSpacingShowText ? 2 : 0] as (number | null | { unicode: string; width: number })[];
      if (!Array.isArray(glyphs)) continue;
      const matrix = U.transform(viewport.transform, U.transform(state.ctm, state.tm));
      const x = matrix[4] + matrix[2] * state.rise, y = matrix[5] + matrix[3] * state.rise;
      if (glyphs.some(g => g && typeof g === 'object' && g.unicode?.trim())
        && (x < -0.5 || y < -0.5 || x > viewport.width + 0.5 || y > viewport.height + 0.5)) return true;
      let advance = 0;
      for (const glyph of glyphs) {
        if (typeof glyph === 'number') advance -= glyph / 1000 * state.size;
        else if (glyph) advance += glyph.width / 1000 * state.size + state.charSpace + (glyph.unicode === ' ' ? state.wordSpace : 0);
      }
      state.tm = U.transform(state.tm, [1, 0, 0, 1, advance * state.hScale, 0]);
    }
  }
  return false;
}

/** Geometry and raw Unicode come directly from the pdf.js already installed with pdf-parse.
 * No private PDFParse.doc access, shelling out, remote font/CMAP URLs or network requests. */
async function checkPdfJs(pdf: Uint8Array, expect: PdfExpectation): Promise<PdfJsResult> {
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
    const lines: Token[][] = [];
    const pages: Token[][] = [];
    let nextId = 0, anyText = false;
    for (let n = 1; n <= document.numPages; n++) {
      const page = await document.getPage(n), viewport = page.getViewport({ scale: 1 });
      if (await hasOffPageText(page, pdfjs)) problems.add('clipped');
      const content = await page.getTextContent({ disableNormalization: true });
      const visualGlyphs = content.items.some(item => 'str' in item && presentationForms.test(item.str));
      let line = '';
      const pageTokens: Token[] = [];
      let lastY: number | undefined;
      // pdf.js may split a single word into several glyph runs. Preserve its explicit
      // spaces and concatenate runs before tokenising, rather than inventing word breaks.
      const flush = () => {
        const tokens = words(line).map(text => ({ text, id: nextId++ }));
        if (tokens.length) { lines.push(tokens); pageTokens.push(...tokens); }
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
      flush(); pages.push(pageTokens); page.cleanup();
    }
    if (!anyText || !nextId) problems.add('unreadable');
    const normal = lines.flat();
    // Reverse words per Arabic line, retaining token identities. Latin identifiers retain spelling.
    const reversed = lines.flatMap(line => line.some(t => /\p{Script=Arabic}/u.test(t.text)) ? [...line].reverse() : line);
    const candidates = [normal, reversed], used = new Set<number>();
    const consume = (text: string): boolean => {
      const needle = words(text);
      if (!needle.length) return true;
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
    // Reserve strict Latin sequences before allocating Arabic page-local multisets, longest first within each.
    // Production Chromium 156 (2026-11-30): three LTR words at x=190.219/214.299/239.451, widths
    // 17.248/23.395/23.211, were correctly extracted, but a longer mixed Arabic phrase took their middle
    // token instead of its own later occurrence. The Latin phrase then failed despite sufficient inventory. Reserving
    // the constrained sequence first only changes allocation: every token identity is still consumed once.
    const ordered = [...expect.strings].sort((a, b) => Number(hasArabic(a)) - Number(hasArabic(b))
      || words(b).length - words(a).length);
    for (const text of ordered) if (!consume(text)) result.missing.push(text);
    for (const label of [...expect.labels].sort((a, b) => words(b).length - words(a).length)) consume(label);
    result.extra = normal.filter(t => !used.has(t.id)).map(t => t.text);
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
  const [pdfjs, poppler] = await Promise.all([checkPdfJs(pdf, expect), checkPopplerPdf(pdf, expect, opts)]);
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
