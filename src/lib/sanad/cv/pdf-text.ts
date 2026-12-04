import { normalizeVerbatim } from './verbatim';

export const PDF_BIDI_CONTROLS = /[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;

/** These names carry meaning in their punctuation. Protect them before folding prose.
 * Script boundaries are allowed: Arabic conjunctions commonly touch a tool name. */
const tools = /(?<![a-z0-9])(?:asp\.net|node\.js|\.net|c\+\+|c#|f#|a\+|b2b)(?![a-z0-9+#])/giu;
function protect(text: string, fold: (value: string) => string): string {
  const values: string[] = [];
  // Neutral punctuation next to an RTL run can be painted on the other side
  // of an LTR identifier. These are whole bidi moves, never dropped punctuation.
  const raw = /(?=\p{Script=Arabic})\p{L}/u.test(text)
    ? text.replace(/(?<![a-z\d])\+\+c(?![a-z\d])/giu, 'C++')
      .replace(/(?<![a-z\d])net\.(?![a-z\d])/giu, '.NET')
      .replace(/(?<![a-z\d])#([cf])(?![a-z\d])/giu, '$1#')
      .replace(/(?<![a-z\d])\+a(?![a-z\d])/giu, 'A+')
    : text;
  let marker = 'sanadtool';
  while (raw.normalize('NFKC').toLowerCase().includes(marker)) marker += 'x';
  const masked = raw.normalize('NFKC').replace(tools, value => {
    // B2B has no punctuation of its own, so distinguish the atomic identifier
    // from prose fragments such as "B2-B" after compact whitespace folding.
    values.push(value.toLowerCase() === 'b2b' ? 'b2b\ue000' : value.toLowerCase());
    return ` ${marker}${values.length - 1}marker `;
  });
  return fold(masked).replace(new RegExp(`${marker}(\\d+)marker`, 'g'), (_, index: string) => values[Number(index)]);
}
export const normalizePdfText = (text: string): string => {
  const numbers: string[] = [];
  let marker = 'sanadnumber';
  while (text.normalize('NFKC').toLowerCase().includes(marker)) marker += 'x';
  const raw = text.replace(/\p{N}+(?:[/,]\p{N}+)+/gu, value => {
    numbers.push(normalizeVerbatim(value).replace(/ /g, ''));
    return `${marker}${numbers.length - 1}marker`;
  });
  return protect(raw, normalizeVerbatim).replace(new RegExp(`${marker}(\\d+)marker`, 'g'), (_, index: string) => numbers[Number(index)]);
};
export const compactPdfText = (text: string): string => protect(text,
  value => normalizeVerbatim(value).replace(/[^\p{L}\p{N}]/gu, ''));

/** Read Poppler's explicit LTR embeddings as units inside RTL prose. Controls
 * delimit runs, not parts of words: closing an Excel/number run supplies the
 * boundary before the next Arabic word. A standalone conjunction immediately
 * before an LTR opener is the exception (وSAP). Keep identifier punctuation;
 * only leading neutral prose punctuation can move to the run's other edge. */
export function popplerProseLine(raw: string): string {
  return raw.replace(/\u202a([^\u202a-\u202e]*)\u202c/gu, (match: string, body: string, offset: number) => {
    const value = body.trim();
    const prefix = raw.slice(0, offset);
    // Same glued-number anchor as the gate: padding after a bidi opener
    // cannot turn و11 (or another Arabic-prefixed value) into a free 11.
    const glued = /(?:^|[\s\u202c])و$/u.test(prefix)
      || (/\p{Script=Arabic}$/u.test(prefix) && /^\p{N}/u.test(value));
    const moved = /^(?:\.net)(?![a-z])/iu.test(value) ? value
      : value.replace(/^([.,،·:;—–-]+)\s*([\p{L}\p{N}][\s\S]*)$/u, '$2 $1');
    return `${glued ? '' : ' '}${moved} `;
  }).replace(PDF_BIDI_CONTROLS, '')
    // Equivalent field separator for the existing whole-field matcher. Keep
    // this PDF-only: the pdf.js-alone path retains its current boundaries.
    .replace(/·/gu, ' | ').trim();
}

/** Whole range components only; slashes inside a month/year remain atomic. */
export function reverseNumericRange(text: string): string | null {
  const clean = text.normalize('NFKC').replace(PDF_BIDI_CONTROLS, '');
  if (/\p{L}/u.test(clean)) return null;
  const parts = clean.split(/\s*[-‐-―−]\s*|\s+/u).filter(part => /\p{N}/u.test(part));
  return parts.length < 2 ? null : parts.reverse().join(' - ');
}

/** Two whole years around one RTL connector can resolve as an LTR numeric
 * run followed by that connector. Also expose the complete visual reversal. */
export function yearConnectorAlternatives(text: string): string[] {
  const years = normalizeVerbatim(text).match(/^(\d{4})\s*(حتي|ل)\s*(\d{4})$/u);
  if (!years) return [];
  const [,start,connector,end] = years;
  return [`${start} ${end} ${connector}`, `${connector} ${end} ${start}`];
}
