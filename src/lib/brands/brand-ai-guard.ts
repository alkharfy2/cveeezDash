import { FORBIDDEN_PHRASES, QUALITY_BLOCK_PATTERNS, toAsciiDigits } from '../hallucination-guard';

const mobile = /(?<!\d)0[\s-]*1[\s-]*[0125](?:[\s-]*\d){8}(?!\d)/g;
const number = '\\d+(?:\\.\\d+)?';
function normalize(text: string): string {
  return toAsciiDigits(text).replace(/٪/g, '%').replace(/(?<=\d)[,٬.](?=\d{3}(?:\D|$))/g, '');
}
export function collectAllowedNumbers(texts: string[]): { prices: number[]; phones: string[] } {
  const prices = new Set<number>();
  const phones = new Set<string>();
  for (const text of texts) {
    const ascii = normalize(text);
    for (const match of ascii.matchAll(/\d+(?:\.\d+)?/g)) prices.add(Number(match[0]));
    for (const match of toAsciiDigits(text).matchAll(mobile)) phones.add(match[0].replace(/\D/g, ''));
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
  const currency = new RegExp(`(?<![\\d.])(${number})\\s*(?:جنيه|ج\\.م|EGP|ج(?![\\u0621-\\u064a]))`, 'gi');
  // «بـ» only as its own prefix — a word that merely ends in ب («أسلوب 10 دقايق») is not a price.
  const prefix = new RegExp(`(?<![\\u0621-\\u064a])بـ?\\s*(${number})(?![\\d.])`, 'g');
  for (const match of ascii.matchAll(currency)) if (!opts.allowedPrices.includes(Number(match[1]))) return { ok: false, reason: 'price_not_allowed', flagged: match[1] };
  for (const match of ascii.matchAll(prefix)) {
    const after = ascii.slice(match.index! + match[0].length);
    if (/^\s*(?:قطعة|قطع|حبة|يوم|أيام|ساعة|ساعات|%|كيلو|متر)(?![\u0621-\u064a])/.test(after)) continue;
    if (!opts.allowedPrices.includes(Number(match[1]))) return { ok: false, reason: 'price_not_allowed', flagged: match[1] };
  }
  for (const match of toAsciiDigits(reply).matchAll(mobile)) {
    const phone = match[0].replace(/\D/g, '');
    if (!opts.allowedPhones.includes(phone)) return { ok: false, reason: 'phone_not_allowed', flagged: phone };
  }
  return { ok: true };
}
