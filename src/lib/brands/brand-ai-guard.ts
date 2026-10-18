import { FORBIDDEN_PHRASES, QUALITY_BLOCK_PATTERNS, toAsciiDigits } from '../hallucination-guard';

// Egyptian mobile, local (010…) or international (+20 10… / 0020 10…), tolerant of spaces/dashes.
const mobile = /(?<![\d+])(?:(?:\+|00)[\s-]*2[\s-]*0[\s-]*|0[\s-]*)1[\s-]*[0125](?:[\s-]*\d){8}(?!\d)/g;
const number = '\\d+(?:\\.\\d+)?';
const letter = '\\u0621-\\u064a';
const UNIT_AFTER = new RegExp(`^\\s*(?:قطعة|قطع|حبة|يوم|أيام|ساعة|ساعات|%|كيلو|متر)(?![${letter}])`);
/** Every way a reply can state an amount: «450 ج», «EGP 450», «السعر 450», «بـ450». */
const PRICE_FORMS = [
  new RegExp(`(?<![\\d.])(${number})\\s*(?:جنيه|جنيهات|ج\\.م|EGP|LE|ج(?![${letter}]))`, 'gi'),
  new RegExp(`(?:EGP|LE|ج\\.م|جنيه)\\s*:?\\s*(${number})(?![\\d.])`, 'gi'),
  new RegExp(`(?<![${letter}])(?:ال)?سعر[${letter}]*\\s*(?:هو|هي|:)?\\s*(?:بـ?\\s*)?(${number})(?![\\d.])`, 'g'),
  // «بـ» only as its own prefix — a word that merely ends in ب («أسلوب 10 دقايق») is not a price.
  new RegExp(`(?<![${letter}])بـ?\\s*(${number})(?![\\d.])`, 'g'),
];

function normalize(text: string): string {
  return toAsciiDigits(text).replace(/٪/g, '%').replace(/(?<=\d)[,٬.](?=\d{3}(?:\D|$))/g, '');
}
/** The same subscriber written as 01145166166, +20 114 516 6166 or 00201145166166 → 01145166166. */
function canonicalPhone(raw: string): string {
  return '0' + raw.replace(/\D/g, '').slice(-10);
}
function phonesIn(text: string): string[] {
  return [...toAsciiDigits(text).matchAll(mobile)].map(m => canonicalPhone(m[0]));
}
function pricesIn(ascii: string): number[] {
  const found: number[] = [];
  for (const form of PRICE_FORMS) {
    for (const match of ascii.matchAll(form)) {
      if (form === PRICE_FORMS[3] && UNIT_AFTER.test(ascii.slice(match.index! + match[0].length))) continue;
      found.push(Number(match[1]));
    }
  }
  return found;
}

/**
 * Amounts and phone numbers the owner wrote in the memory / offers. Only numbers written AS a price count —
 * «التوصيل خلال 3 أيام» must not make «السعر 3 جنيه» an allowed price.
 */
export function collectAllowedNumbers(texts: string[]): { prices: number[]; phones: string[] } {
  const prices = new Set<number>();
  const phones = new Set<string>();
  for (const text of texts) {
    for (const phone of phonesIn(text)) phones.add(phone);
    // Phone digits are not amounts: drop them before looking for prices.
    for (const price of pricesIn(normalize(toAsciiDigits(text).replace(mobile, ' ')))) prices.add(price);
  }
  return { prices: [...prices], phones: [...phones] };
}

export type BrandGuardResult = { ok: boolean; reason?: 'empty_reply' | 'reply_too_long' | 'quality_block' | 'forbidden_claim' | 'price_not_allowed' | 'phone_not_allowed'; flagged?: string };
export function validateBrandReply(reply: string, opts: { allowedPrices: number[]; allowedPhones: string[] }): BrandGuardResult {
  if (!reply.trim()) return { ok: false, reason: 'empty_reply' };
  if (reply.length > 1200) return { ok: false, reason: 'reply_too_long' };
  const ascii = normalize(reply);
  for (const pattern of QUALITY_BLOCK_PATTERNS) {
    const hit = ascii.match(pattern);
    if (hit) return { ok: false, reason: 'quality_block', flagged: hit[0] };
  }
  const genericClaims = [...FORBIDDEN_PHRASES.filter(p => p === 'مضمون 100%'), 'guaranteed'];
  for (const phrase of genericClaims) if (ascii.toLowerCase().includes(phrase)) return { ok: false, reason: 'forbidden_claim', flagged: phrase };
  const allowedPhones = new Set(opts.allowedPhones.map(canonicalPhone));
  for (const phone of phonesIn(reply)) if (!allowedPhones.has(phone)) return { ok: false, reason: 'phone_not_allowed', flagged: phone };
  const withoutPhones = normalize(toAsciiDigits(reply).replace(mobile, ' '));
  for (const price of pricesIn(withoutPhones)) if (!opts.allowedPrices.includes(price)) return { ok: false, reason: 'price_not_allowed', flagged: String(price) };
  return { ok: true };
}
