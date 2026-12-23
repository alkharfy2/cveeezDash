/**
 * Arabic text normalisation shared by the funnel engine and the completeness
 * gate.
 *
 * It lives in its own module because the two used to disagree. The engine
 * normalised (so it recognised "مفيـــش" with tatweel, "مفيش" with diacritics,
 * "علي"/"على") while the gate matched raw text — so the same words that let a
 * client skip a question in the engine were read by the gate as REAL DATA. A
 * client who answered "مفيـــش" to the education question had seven characters
 * of "I have none" stored as their qualification, the blocking check passed,
 * and the generator was handed a client with no education and told to write a
 * CV — which is precisely the fabrication the gate exists to prevent.
 *
 * Anything that decides whether a client's words are an ANSWER or CONTENT must
 * normalise through here.
 */

/** Arabic-Indic → ASCII digits, so "٢" and "2" both work as a menu shortcut. */
export function normalizeDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
          .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export const stripInvisibleMarks = (s: string): string => s.replace(/[\u200B-\u200F\u061C\uFEFF\u202A-\u202E\u2066-\u2069]/g, '');

/** One message is normalised a few hundred times while it is read: the last answer of each is kept. */
let lastText: readonly [string, string] = ['', ''], lastLoose: readonly [string, string] = ['', ''];
export function normalizeText(s: string): string {
  if (lastText[0] !== s) lastText = [s, foldText(s)];
  return lastText[1];
}
function foldText(s: string): string {
  return normalizeDigits(stripInvisibleMarks(s))
    // INVISIBLE CHARACTERS FIRST. Zero-width joiners and bidi marks ride along
    // in anything copied, pasted or forwarded — and WhatsApp is a paste-heavy
    // medium. They survived every other rule here, so `^لا(\s|$)` failed on a
    // "لا" carrying a trailing RLM: the client said no, the character after it
    // was U+200F rather than whitespace, and they were asked for the file
    // again until the stall rule paged a human.
    .trim()
    .toLowerCase()
    // Strip Arabic diacritics and tatweel — clients type both forms freely.
    .replace(/[ً-ْـ]/g, '')
    // Unify alef/ya/ta-marbuta variants: "أحمد"/"احمد", "علي"/"على".
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    // Hamza seats: "مسئول"/"مسؤول", "شئون"/"شؤون".
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')
    // Egyptians write V as ڤ — "سي ڤي", "ڤودافون". Unfolded, neither the CV
    // remap nor any token comparison could ever fire on it.
    .replace(/[ڤﭬ]/g, 'ف')
    .replace(/گ/g, 'ك')
    .replace(/\s+/g, ' ');
}

/**
 * Normalised AND stripped of punctuation and emoji.
 *
 * Used where the two sides of a comparison must be shaped identically: option
 * titles were being stripped while the client's text was not, so a client who
 * pasted a button's own label back — "سيرة ذاتية (CV)" — matched nothing,
 * because one side had lost its brackets and the other had not.
 */
export function normalizeLoose(s: string): string {
  if (lastLoose[0] !== s) lastLoose = [s, foldLoose(s)];
  return lastLoose[1];
}
function foldLoose(s: string): string {
  return normalizeText(s)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    // "سي في" is how the product's own name is said out loud, and it is a very
    // common way to ask for one. Both tokens are two letters, so every
    // length-based rule downstream discarded them and the clearest possible
    // buy-signal matched nothing.
    // Article-tolerant: "عايز السي في" is as common as "عايز سي في", and "السي"
    // is four characters so it also survived the ≥5 article strip below — the
    // clearest possible buy-signal matched nothing at all.
    .replace(/(^|\s)(?:ال)?سي\s*في(\s|$)/g, '$1cv$2')
    .replace(/(^|\s)(?:ال)?سيفي(\s|$)/g, '$1cv$2')
    // «C.V» has just lost its dot.
    .replace(/(^|\s)c\s+v(?=\s|$)/g, '$1cv')
    .replace(/\s+/g, ' ')
    .trim()
    // Drop the definite article from each word.
    //
    // "عايز السيرة الذاتية" is the single most natural way an Egyptian client
    // asks for this product, and it matched NOTHING: containment failed because
    // "ال" breaks the substring, and word overlap scored zero because "السيره"
    // and "سيره" are different tokens. On paid Facebook traffic, at the first
    // message. Only stripped when a real word is left behind, so "الف" and
    // "الله" survive intact.
    .split(' ')
    .map((w) => (w.startsWith('ال') && w.length >= 5 ? w.slice(2) : w))
    .join(' ');
}
