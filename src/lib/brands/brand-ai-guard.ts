import { FORBIDDEN_PHRASES, QUALITY_BLOCK_PATTERNS, toAsciiDigits } from '../hallucination-guard';

// Mobile and landline formats share extraction and stripping so phones never become prices. Mobiles (01[0125] + 8)
// accept dot/slash separators and a bare «20» (wa.me links). Landlines need a leading 0 or an explicit +20/0020 and
// only space/dash separators — a bare «20…» or slashed groups are years, dates, sizes or order numbers.
const phone = /(?<![\d+])(?:(?:(?:\+|00)?[\s.\/-]*2[\s.\/-]*0[\s.\/-]*|0[\s.\/-]*)1[\s.\/-]*[0125](?:[\s.\/-]*\d){8}|(?:(?:\+|00)[\s-]*2[\s-]*0[\s-]*|0[\s-]*)[2-9](?:[\s-]*\d){7,8})(?!\d)/g;
const number = '\\d+(?:\\.\\d+)?';
const letter = '\\u0621-\\u064a';
const UNIT_AFTER = new RegExp(`^\\s*(?:قطعة|قطع|حبة|يوم|أيام|ساعة|ساعات|%|كيلو|متر|شهر|شهور|أشهر|اشهر|سنة|سنه|سنين|سنوات|أسبوع|اسبوع|أسابيع|اسابيع|لون|ألوان|الوان|مقاس|مقاسات|دقيقة|دقايق|دقائق|مرة|مرات|مره|قطعه|حبه|جرام|جم|لتر|سم|مم|كجم|علبة|عبوة|كرتونة|دستة|نجوم|نجمة)(?![${letter}])`);
const currency = `(?:جنيهات|جنيه|جنية|ج\\.م|EGP|LE|ج(?![${letter}]))`;
const numberWords = 'واحد|اتنين|اثنين|تلاتة|ثلاثة|اربعة|أربعة|خمسة|ستة|سبعة|تمانية|ثمانية|تسعة|عشرة|عشرين|تلاتين|ثلاثين|اربعين|أربعين|خمسين|ستين|سبعين|تمانين|ثمانين|تسعين|مية|ميه|مائة|مئة|ميت|ميتين|مئتين|تلتمية|ثلاثمائة|ربعمية|أربعمائة|خمسمية|خمسمائة|ستمية|ستمائة|سبعمية|سبعمائة|تمنمية|ثمانمائة|تسعمية|تسعمائة|ألف|الف|آلاف|الاف|ألفين|الفين';
const WORD_PRICE = new RegExp(`(?<![${letter}])(?:بـ?\\s*)?(?:${numberWords})(?:\\s*و\\s*(?:${numberWords}))*\\s*${currency}(?![${letter}])`, 'gi');
/** Every way a reply can state an amount: «450 ج», «EGP 450», «السعر 450», «بـ450». */
const PRICE_FORMS = [
  new RegExp(`(?<![\\d.])(${number})\\s*${currency}`, 'gi'),
  new RegExp(`(?:EGP|LE|ج\\.م|جنيه)\\s*:?\\s*(${number})(?![\\d.])`, 'gi'),
  new RegExp(`(?<![${letter}])(?:ال)?سعر[${letter}]*\\s*(?:هو|هي|:)?\\s*(?:بـ?\\s*)?(${number})(?![\\d.])`, 'g'),
  // «بـ» only as its own prefix — a word that merely ends in ب («أسلوب 10 دقايق») is not a price.
  new RegExp(`(?<![${letter}])بـ?\\s*(${number})(?![\\d.])`, 'g'),
  // A range «100-150 جنيه»: the first end is a price too. No «/» — «مقاس 42 / 450 جنيه» is a size and a price.
  new RegExp(`(?<![\\d.])(${number})\\s*(?:-|–|لـ?|ل|إلى|الى|و|أو|او)\\s*${number}\\s*${currency}`, 'gi'),
];

function normalize(text: string): string {
  const thousand = `(?:ألف|الف|آلاف|الاف|الآف)(?![${letter}])`;
  return toAsciiDigits(text).replace(/٪/g, '%').replace(/(?<=\d)[,٬.](?=\d{3}(?:\D|$))/g, '')
    // Whole amounts first: «3 آلاف و500» is 3500 (not an allowed 3000 plus an allowed 500), and «3-5 آلاف» is 3000–5000.
    .replace(new RegExp(`(${number})\\s*${thousand}\\s*و\\s*(\\d{1,3})(?![\\d.])`, 'g'), (_, n: string, rest: string) => String(Number(n) * 1000 + Number(rest)))
    .replace(new RegExp(`(?<![\\d.])(${number})(\\s*(?:-|–|لـ?|ل|إلى|الى|أو|او)\\s*)(${number})\\s*${thousand}`, 'g'), (_, a: string, sep: string, b: string) => `${Number(a) * 1000}${sep}${Number(b) * 1000}`)
    .replace(new RegExp(`(${number})\\s*${thousand}`, 'g'), (_, n: string) => String(Number(n) * 1000))
    .replace(new RegExp(`(?<![${letter}])(?:ألفين|الفين)(?=\\s*${currency})`, 'gi'), '2000')
    .replace(new RegExp(`(?<![${letter}])(?:ألف|الف)(?=\\s*${currency})`, 'gi'), '1000');
}
/** Strip only the country prefix so mobiles and shorter landlines retain the same local form. */
function canonicalPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits.startsWith('0020') ? '0' + digits.slice(4) : digits.startsWith('20') ? '0' + digits.slice(2) : digits;
}
function phonesIn(text: string): string[] {
  return [...toAsciiDigits(text).matchAll(phone)].map(m => canonicalPhone(m[0]));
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
    for (const price of pricesIn(normalize(toAsciiDigits(text).replace(phone, ' ')))) prices.add(price);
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
  const withoutPhones = normalize(toAsciiDigits(reply).replace(phone, ' '));
  const wordPrice = [...withoutPhones.matchAll(WORD_PRICE)][0];
  if (wordPrice) return { ok: false, reason: 'price_not_allowed', flagged: wordPrice[0] };
  for (const price of pricesIn(withoutPhones)) if (!opts.allowedPrices.includes(price)) return { ok: false, reason: 'price_not_allowed', flagged: String(price) };
  return { ok: true };
}
