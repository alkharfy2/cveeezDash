import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PdfExpectation } from './pdf-gate';
import { normalizeVerbatim } from './verbatim';
import { compactPdfText, normalizePdfText, PDF_BIDI_CONTROLS as CONTROLS, reverseNumericRange, yearConnectorAlternatives } from './pdf-text';
import { SKILL_GROUP_LABELS } from './skill-groups';
import { popplerViews, occurrences, allocate } from './pdf-poppler-match';

const SKILL_LABELS: ReadonlySet<string> = new Set(Object.values(SKILL_GROUP_LABELS).flatMap(label => [label.ar, label.en]));

export type PopplerProblem = 'too_many_pages' | 'missing_text' | 'extra_text' | 'presentation_forms'
  | 'replacement_char' | 'split_words' | 'engine_error';
export interface PopplerResult {
  ok: boolean; pages: number; problems: PopplerProblem[]; missing: string[]; extra: string[];
  engine: 'poppler'; version: string | null;
}
export interface PopplerOptions {
  encoding: 'utf8'; timeout: number; maxBuffer: number; windowsHide: boolean;
}
/** Process seam: tests supply stdout/stderr without launching any binary. */
export type PopplerRunner = (file: string, args: string[], options: PopplerOptions) => Promise<{ stdout: string; stderr: string }>;
export type PopplerEnv = Readonly<Record<string, string | undefined>>;
const run: PopplerRunner = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, options, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
});
const processOptions: PopplerOptions = { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
const versions = new WeakMap<PopplerRunner, Promise<string>>();

/** One private file lifecycle for both input extraction and the output gate. */
async function withPdfFile<T>(pdf: Uint8Array, use: (path: string) => Promise<T>): Promise<T> {
  const directory = await fs.mkdtemp(join(tmpdir(), 'sanad-pdf-'));
  try {
    const path = join(directory, 'input.pdf');
    await fs.writeFile(path, pdf, { mode: 0o600, flag: 'wx' });
    return await use(path);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

/** Optional INPUT text source. Missing binaries, deadlines, overflow and cleanup errors fail soft. */
export async function extractPopplerText(pdf: Uint8Array,
  opts: { env?: PopplerEnv; poppler?: PopplerRunner } = {}): Promise<string | null> {
  try {
    return await withPdfFile(pdf, async path => {
      const { stdout } = await (opts.poppler ?? run)(popplerBin('pdftotext', opts.env),
        ['-enc', 'UTF-8', path, '-'], { ...processOptions });
      return stdout.trim() && !stdout.includes('\0') && Buffer.byteLength(stdout, 'utf8') <= processOptions.maxBuffer
        ? stdout : null;
    });
  } catch { return null; }
}

/** Every page as a JPEG, by page number (a public document, for whoever cannot open a hundred-page PDF on a phone). */
export async function renderPdfPages(pdf: Uint8Array, opts: { env?: PopplerEnv; poppler?: PopplerRunner; timeoutMs?: number } = {}): Promise<Map<number, Uint8Array>> {
  return withPdfFile(pdf, async path => {
    const folder = dirname(path);
    await (opts.poppler ?? run)(popplerBin('pdftoppm', opts.env), ['-jpeg', '-r', '72', path, join(folder, 'page')], { ...processOptions, timeout: opts.timeoutMs ?? 120_000 });
    const pages = new Map<number, Uint8Array>();
    for (const file of await fs.readdir(folder)) {
      const page = /^page-(\d+)\.jpg$/.exec(file)?.[1];
      if (page) pages.set(Number(page), await fs.readFile(join(folder, file)));
    }
    return pages;
  });
}

export function popplerBin(name: 'pdftotext' | 'pdfinfo' | 'pdftoppm', env: PopplerEnv = process.env): string {
  return env.SANAD_POPPLER_BIN ? join(env.SANAD_POPPLER_BIN, name) : name;
}
function version(runner: PopplerRunner, env: PopplerEnv): Promise<string> {
  let cached = versions.get(runner);
  if (!cached) {
    cached = runner(popplerBin('pdftotext', env), ['-v'], { ...processOptions }).then(({ stdout, stderr }) => {
      const value = `${stdout}\n${stderr}`.match(/^pdftotext version ([\d]+(?:\.[\d]+)+(?:[-\w.]*)?)\s*$/m)?.[1];
      if (!value) throw new Error('Invalid version');
      return value;
    });
    versions.set(runner, cached);
  }
  return cached;
}
/**
 * Letters/digits and protected tool identities, in logical order.
 * Neutral punctuation and layout whitespace are ignored for content inventory; every letter/digit must
 * still be present, contiguous per expected string, in logical order, exactly once. Arabic word integrity
 * is checked separately BEFORE removing whitespace: kerning gaps must fail as split_words.
 */
export const letterDigits = (text: string): string =>
  compactPdfText(text.normalize('NFKC').replace(CONTROLS, ''));

/** Exact word-level check, independent of the inventory normalizer. Only NFKC and
 * bidi controls are folded; no spelling, diacritic, substring or punctuation tolerance.
 * A missing intact occurrence fails when consecutive whole tokens, separated ONLY by
 * whitespace, spell that expected Arabic word (>=3 Arabic letters). Counts protect repeats.
 */
export function hasSplitArabicWords(expected: string[], output: string): boolean {
  const clean = (text: string) => text.normalize('NFKC').replace(CONTROLS, '');
  const tokens = (text: string) => [...clean(text).matchAll(/[\p{L}\p{N}\p{M}]+/gu)];
  // Marks are folded for DETECTION only: pdftotext moves harakat inside the split («مؤسسًا» → «مؤسًس ا»,
  // production 2026-11-30), so an exact-with-marks comparison missed real splits. Folding only finds more splits.
  const fold = (word: string) => word.replace(/\p{M}/gu, '');
  const required = new Map<string, number>();
  for (const text of expected) for (const [word] of tokens(text)) {
    if (!/^(?:(?=\p{Script=Arabic})\p{L}|\p{M})+$/u.test(word)
      || (word.match(/(?=\p{Script=Arabic})\p{L}/gu) ?? []).length < 3) continue;
    required.set(fold(word), (required.get(fold(word)) ?? 0) + 1);
  }
  const raw = clean(output), actual = tokens(raw);
  for (const [word, count] of required) {
    if (actual.filter(([token]) => fold(token) === word).length >= count) continue;
    for (let i = 0; i < actual.length; i++) {
      let joined = fold(actual[i][0]);
      for (let j = i + 1; joined.length < word.length && j < actual.length; j++) {
        const previous = actual[j - 1];
        if (!/^\s+$/u.test(raw.slice(previous.index! + previous[0].length, actual[j].index))) break;
        joined += fold(actual[j][0]);
        if (joined === word) return true;
        if (!word.startsWith(joined)) break;
      }
    }
  }
  return false;
}
/** Inside a left-to-right line, pdftotext emits a multi-word Arabic run in visual WORD order («مصر،القاهرة» for
 * «القاهرة، مصر»); letters inside each word stay logical. This variant reverses only those runs' word order. */
export function arabicRunsReversed(text: string): string {
  const tokens = text.normalize('NFKC').replace(CONTROLS, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => { out.push(...run.reverse()); run = []; };
  for (const token of tokens) {
    if (/\p{Script=Arabic}/u.test(token)) run.push(token); else { flush(); out.push(token); }
  }
  flush();
  return letterDigits(out.join(' '));
}
/** A letters-free range («2011-2013», «01/2011 - 03/2013») on an Arabic line: Unicode bidi turns its numbers into
 * Arabic numbers (W2), so a dash or space between them stays neutral and resolves right-to-left. Chromium prints the
 * parts in reverse order («2013-2011»), each part intact, and poppler extracts them as printed (measured on
 * production, 2026-11-30). This variant reverses only the order of the dash/space-separated parts. */
export function numericRangeReversed(text: string): string | null {
  const reversed = reverseNumericRange(text);
  return reversed === null ? null : letterDigits(reversed);
}
const CONSUMED = '\u0000';
/** Leftover letters/digits as readable fragments (consumed regions separate them). */
const fragments = (text: string): string[] => text.split(CONSUMED).filter(Boolean);
const compactIdentifier = (text: string) => text.normalize('NFKC').replace(/\s/gu, '');
function identifierKey(text: string): string {
  // URL paths/queries keep their case; only scheme and host are insensitive.
  if (/^(?:https?:\/\/|www\.)/i.test(text) || (!text.includes('@') && /^[a-z\d-]+\./i.test(text)))
    return text.replace(/^(?:https?:\/\/)?[^/?#]+/i, host => host.toLowerCase());
  if (text.includes('@')) return text.toLowerCase();
  return text;
}

/** Production Poppler 22.12 can exchange the end year and parenthesised duration
 * on an Arabic date line. Keep every nonnumeric token in its exact slot and every
 * whole digit-only token with multiplicity; never permute digits within a number,
 * glued values (و11), words, lines, or regions already consumed by another string.
 * The caller additionally requires an exact independent pdf.js sequence match. */
function durationNumberVariants(text: string, lines: string[]): { needle: string; at: number }[] {
  if (!/(?=\p{Script=Arabic})\p{L}/u.test(text) || !/\([^)]*\p{N}[^)]*\)/u.test(text)) return [];
  // Poppler 26.09 emits «و\u202a ١١\u202c» for the glued «و١١».
  // Fold only padding introduced after a bidi opener, never arbitrary whitespace
  // or newlines. The glued value stays a fixed nonnumeric token, not a free number.
  const tokensOf = (value: string) => normalizeVerbatim(value
    .replace(/(?<=\p{Script=Arabic})[\u202a\u202b\u202d\u202e\u2066-\u2068]+[ \t]*(?=\p{N})/gu, '')).split(' ').filter(Boolean);
  const expected = tokensOf(text), numeric = (s: string) => /^\d+$/u.test(s);
  const numbers = expected.filter(numeric).sort().join(' ');
  if (expected.filter(numeric).length < 2) return [];
  const variants: { needle: string; at: number }[] = [];
  let lineAt = 0;
  for (const line of lines) {
    const tokens = tokensOf(line);
    for (let i = 0; i <= tokens.length - expected.length; i++) {
      const candidate = tokens.slice(i, i + expected.length);
      if (expected.every((word, j) => numeric(word) ? numeric(candidate[j]) : candidate[j] === word)
        && candidate.filter(numeric).sort().join(' ') === numbers) variants.push({
          needle: letterDigits(candidate.join(' ')), at: lineAt + letterDigits(tokens.slice(0, i).join(' ')).length,
        });
    }
    lineAt += letterDigits(line).length;
  }
  return variants;
}

export async function checkPopplerPdf(pdf: Uint8Array, expect: PdfExpectation,
  opts: { env?: PopplerEnv; poppler?: PopplerRunner; pdfjsExactStrings?: Promise<ReadonlySet<string>> } = {}): Promise<PopplerResult> {
  const result: PopplerResult = { ok: false, pages: 0, problems: [], missing: [], extra: [], engine: 'poppler', version: null };
  const problems = new Set<PopplerProblem>(), env = opts.env ?? process.env, runner = opts.poppler ?? run;
  try {
    if (!Number.isSafeInteger(expect.maxPages) || expect.maxPages < 1) throw new Error('Invalid page limit');
    await withPdfFile(pdf, async path => {
      result.version = await version(runner, env);
      const info = await runner(popplerBin('pdfinfo', env), [path], { ...processOptions });
      const matches = [...info.stdout.matchAll(/^Pages:[ \t]*(\d+)[ \t]*\r?$/gm)];
      const pages = Number(matches[0]?.[1]);
      if (matches.length !== 1 || !Number.isSafeInteger(pages) || pages < 1) throw new Error('Invalid pages');
      result.pages = pages;
      if (pages > expect.maxPages) problems.add('too_many_pages');
      const { stdout } = await runner(popplerBin('pdftotext', env), ['-enc', 'UTF-8', path, '-'], { ...processOptions });
      // Poppler terminates every page with FF, including the final (possibly blank) page.
      const rawPages = stdout.split('\f');
      if (rawPages.at(-1)?.trim() === '') rawPages.pop();
      if (rawPages.length !== pages || !stdout.includes('\f') || stdout.includes('\0')) throw new Error('Invalid text pages');
      if (/[\ufb50-\ufdff\ufe70-\ufefc]/u.test(stdout)) problems.add('presentation_forms');
      if (/\ufffd/u.test(stdout)) problems.add('replacement_char');
      if (hasSplitArabicWords(expect.strings, stdout)) problems.add('split_words');
      const rawIdentifiers = compactIdentifier(stdout);
      for (const identifier of expect.identifiers ?? []) {
        const needle = compactIdentifier(identifier), key = identifierKey(needle);
        let found = false;
        for (let at = 0; at <= rawIdentifiers.length - needle.length; at++) {
          if (identifierKey(rawIdentifiers.slice(at, at + needle.length)) === key) { found = true; break; }
        }
        if (!found) result.missing.push(identifier);
      }
      const textLines = rawPages.flatMap(page => page.split(/\r?\n/u));
      const { views, original } = popplerViews(textLines);
      const pdfjsExact = await opts.pdfjsExactStrings;
      const required = expect.strings.filter(text => letterDigits(text)).map(text => {
        const variants = [letterDigits(text)];
        if (/\p{Script=Arabic}/u.test(text)) variants.push(arabicRunsReversed(text));
        const range = numericRangeReversed(text);
        if (range) variants.push(range);
        const candidates = occurrences(views, variants);
        // Do not compose numeric movement with the alternative Arabic WORD order:
        // that would authorize a changed duration suffix using two tolerances.
        if (pdfjsExact?.has(text)) {
          const glued = normalizePdfText(text).match(/(?:(?=\p{Script=Arabic})\p{L})+\d+/gu) ?? [];
          candidates.push(...occurrences(views, [letterDigits(text)], true, glued));
          // Poppler sometimes emits the continuation of a mixed RTL paragraph
          // before its preceding physical line. Independent sequence proof is
          // mandatory; this is not an unordered word inventory.
          if (/\p{Script=Arabic}/u.test(text) && /\p{Script=Latin}/u.test(text))
            candidates.push(...occurrences([...views].reverse(), [letterDigits(text)]));
          const alternatives = yearConnectorAlternatives(text).map(letterDigits);
          if (alternatives.length) {
            for (const line of views) candidates.push(...occurrences([line], alternatives));
          }
        }
        if (pdfjsExact?.has(text)) for (const variant of durationNumberVariants(text, textLines)) {
          const letters = original.slice(variant.at, variant.at + variant.needle.length);
          if (letters.map(c => c.value).join('') === variant.needle)
            candidates.push({ids: letters.map(c => c.id), score: 30});
        }
        return {text, candidates};
    });
    const { used, matched } = allocate(required);
    // Physical column detection can interleave a complete neighbouring bullet
    // between two lines of one mixed paragraph. Remove only already-owned ink,
    // then require the same contiguous logical sequence and independent proof.
    // Numeric duration tolerances never use this path.
    for (const [i, field] of required.entries()) {
      if (matched.has(i) || !pdfjsExact?.has(field.text)
        || !/\p{Script=Arabic}/u.test(field.text) || !/\p{Script=Latin}/u.test(field.text)) continue;
      const remaining = views.map(line => line.map(view => ({...view, letters: view.letters.filter(c => !used.has(c.id))})));
      const candidate = [...occurrences(remaining, [letterDigits(field.text)]),
        ...occurrences([...remaining].reverse(), [letterDigits(field.text)])][0];
      if (candidate) { candidate.ids.forEach(id => used.add(id)); matched.add(i); }
    }
    required.forEach((field, i) => { if (!matched.has(i)) result.missing.push(field.text); });
    // Headings are optional whole lines. Approved content owns its occurrence
    // first, even when a project happens to be called Education or Skills.
    for (const label of expect.labels) {
      const key = letterDigits(label);
      const line = views.find(v => v.some(view => view.letters.map(c => c.value).join('') === key
        && view.letters.every(c => !used.has(c.id))));
      if (line) { line[0].letters.forEach(c => used.add(c.id)); continue; }
      // A skill-group label shares its line with the skills it names (owner 4-أ). It must sit at the line's edge, right
      // against approved text, so a stray copy of the same words elsewhere is still extra text. Poppler may emit a mixed
      // Arabic line in physical order, which puts the opening (right-hand) label last.
      if (!SKILL_LABELS.has(label)) continue;
      const own = (letters: typeof original, next?: (typeof original)[number]) => !!next && used.has(next.id)
        && letters.map(c => c.value).join('') === key && letters.every(c => !used.has(c.id)) ? letters : null;
      const lead = views.map(([{ letters }]) => own(letters.slice(0, key.length), letters[key.length])
        ?? (/\p{Script=Arabic}/u.test(label) ? own(letters.slice(-key.length), letters.at(-key.length - 1)) : null)).find(Boolean);
      lead?.forEach(c => used.add(c.id));
    }
    result.extra = fragments(original.map(c => used.has(c.id) ? CONSUMED : c.value).join(''));
    if (result.missing.length) problems.add('missing_text');
    if (result.extra.length) problems.add('extra_text');
    });
  } catch { problems.add('engine_error'); }
  result.problems = [...problems]; result.ok = !result.problems.length;
  return result;
}
