import { randomBytes } from 'node:crypto';
import { finishMaster, makeClause, validateMaster } from '../cv/master';
import type { MasterCv } from '../cv/types';

export const ARABIC_RIGHT = 'اأإآدذرزوؤةى';
export const ARABIC_DUAL = 'بئتثجحخسشصضطظعغفقكلمنهي';
const HARAKAT = 'ًٌٍَُِّْ';
const ALEF = 'اأإآ';
// Extended right-joiners from Unicode 17 ArabicShaping.txt. ى deliberately follows
// the QA contract's right-joining group. https://www.unicode.org/Public/17.0.0/ucd/ArabicShaping.txt
const EXTENDED_RIGHT = /[\u0671-\u0673\u0675-\u0677\u0688-\u0699\u06c0\u06c3-\u06cb\u06cd\u06cf\u06d2\u06d3\u06d5\u06ee\u06ef\u0759-\u075b\u076b\u076c\u0771\u0773\u0774\u0778\u0779\u0870-\u0882\u088e\u08aa-\u08ac\u08ae\u08b1\u08b2\u08b9]/u;
const DUAL = /[\u0620\u0626\u0628\u062a-\u062e\u0633-\u063f\u0641-\u0647\u064a\u066e\u066f\u0678-\u0687\u069a-\u06bf\u06c1\u06c2\u06cc\u06ce\u06d0\u06d1\u06fa-\u06fc\u06ff\u0750-\u0758\u075c-\u076a\u076d-\u0770\u0772\u0775-\u0777\u077a-\u077f\u0886\u0889-\u088d\u088f\u08a0-\u08a9\u08af\u08b0\u08b3-\u08b8\u08ba-\u08c8]/u;

/** Buffered CSPRNG with rejection sampling, no content-derived seed or modulo bias. */
function randomPicker() {
  let bytes = Buffer.alloc(0), cursor = 0;
  return (pool: string) => {
    const choices = [...pool], limit = 256 - 256 % choices.length;
    let n: number;
    do {
      if (cursor === bytes.length) { bytes = randomBytes(1024); cursor = 0; }
      n = bytes[cursor++];
    } while (n >= limit);
    return choices[n % choices.length];
  };
}

/** Preserve literal lam-alef pairs, hamza, tatweel, controls and all non-letter layout.
 * Extended Arabic right-joiners use the right pool too; ى follows the requested QA class. */
export function rewriteTwinText(text: string): string {
  const pick = randomPicker(), chars = [...text];
  const adjacentLetter = (index: number, step: -1 | 1) => {
    let next = index + step;
    while (next >= 0 && next < chars.length && /\p{M}/u.test(chars[next])) next += step;
    return chars[next] ?? '\0';
  };
  return chars.map((c, i) => {
    if (c === 'ء' || c === 'ـ') return c;
    if (c === 'ل' && ALEF.includes(adjacentLetter(i, 1))) return 'ل';
    if (ALEF.includes(c) && adjacentLetter(i, -1) === 'ل') return pick(ALEF);
    // Presentation-form lam-alef stays a pair with the same isolated/final form.
    if (/[\ufef5-\ufefc]/u.test(c)) return String.fromCharCode(0xfef5 + 2 * Number(pick('0123')) + (c.charCodeAt(0) - 0xfef5) % 2);
    if (/[\u064b-\u065f\u0670]/u.test(c)) return pick(HARAKAT);
    if (ARABIC_RIGHT.includes(c) || EXTENDED_RIGHT.test(c)) return pick(ARABIC_RIGHT);
    if (/[\u0883-\u0885]/u.test(c)) return 'ـ';
    if (/\p{Script=Arabic}/u.test(c) && /\p{L}/u.test(c)) return pick(DUAL.test(c) ? ARABIC_DUAL : 'ءٴ');
    if (/\p{Script=Latin}/u.test(c) && /\p{L}/u.test(c)) return pick(c === c.toUpperCase() ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' : 'abcdefghijklmnopqrstuvwxyz');
    if (/[0-9]/u.test(c)) return pick('0123456789');
    if (/[٠-٩]/u.test(c)) return pick('٠١٢٣٤٥٦٧٨٩');
    return c;
  }).join('');
}

const words = (text: string) => text.match(/\p{L}{3,}/gu) ?? [];
/** Fixed, content-free character masks retain contact lengths, case, digit scripts,
 * separators and URL protocol. These are display-only: QA never contacts these addresses. */
export function syntheticContact(text: string, kind: 'email' | 'phone' | 'link'): string {
  const protocol = kind === 'link' ? text.match(/^https?:\/\//iu)?.[0] ?? '' : '';
  let ipv6 = false;
  return protocol + [...text.slice(protocol.length)].map(c => {
    if (c === '[') ipv6 = true;
    if (c === ']') ipv6 = false;
    if (/[0-9]/u.test(c)) return kind === 'link' ? '1' : '7';
    if (/[٠-٩]/u.test(c)) return '٧';
    if (kind === 'link' && ipv6 && /[a-f]/iu.test(c)) return c === c.toUpperCase() ? 'A' : 'a';
    if (/[A-Z]/u.test(c)) return 'X';
    if (/\p{L}/u.test(c)) return 'x';
    return c;
  }).join('');
}
/** Only structural ids/references survive the clone. No original hashes, prompt strings,
 * parsed dates or content-bearing metadata are returned. Contacts are fixed synthetics;
 * their digit scripts, punctuation positions and scheme/bare-host form survive. */
export function structuralTwin(source: MasterCv): MasterCv {
  if (validateMaster(source).length) throw new Error('invalid_twin_source');
  // Rebuild only visible clauses. Hidden originals must neither survive nor reappear in synthetic text.
  const blocked = new Set(source.clauses.flatMap(c => [c, ...c.basis?.evidence ?? [], ...c.basis?.restore ?? []])
    .flatMap(c => words(c.text).map(w => w.toLowerCase())));
  const clauses = source.clauses.map(c => {
    let text: string;
    if (c.kind === 'email' || c.kind === 'link' || c.kind === 'phone') text = syntheticContact(c.text, c.kind);
    else {
      let attempts = 0;
      do {
        if (++attempts > 128) throw new Error('twin_word_collision');
        text = rewriteTwinText(c.text);
      } while (words(text).some(w => blocked.has(w.toLowerCase())));
    }
    const clause = makeClause(c.id, c.kind, text, c.origin, () => c.verbatim);
    if (!clause) throw new Error('invalid_twin_clause');
    return clause;
  });
  const twin = finishMaster({ schemaVersion: 1, version: 1, hash: '', lang: 'mixed', clauses,
    sections: structuredClone(source.sections), source: { kinds: ['text'], textLayer: true, promptVersion: 'qa-twin-v1' },
    reviewRequired: false, reviewReasons: [] });
  if (validateMaster(twin).length) throw new Error('invalid_twin');
  return twin;
}
