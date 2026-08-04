/**
 * Hallucination Guard — validate AI replies before sending.
 * Prevents AI from inventing prices, made-up services, or unsafe claims.
 */

// Allowed price ranges per service — official 2026 list (matches PRICING_BLOCK in pricing-config.ts).
// Ranges span the language/experience variants.
const ALLOWED_PRICE_RANGES = [
  { service: 'ATS', min: 250, max: 500 },
  { service: 'Standard', min: 200, max: 500 },
  { service: 'LinkedIn', min: 500, max: 2000 },
  { service: 'Portfolio PDF', min: 1000, max: 2000 },
  { service: 'Portfolio Landing Page', min: 1500, max: 2500 },
  { service: '10 job sites', min: 700, max: 700 },
  // Additional services — official 2026 flat prices.
  { service: 'Europass', min: 500, max: 500 },
  { service: 'CV edit', min: 150, max: 150 },
  { service: 'Gulf CV', min: 500, max: 500 }, // dual-language (AR+EN), Saudi market
  // Bundles (الباقات التوفيرية).
  { service: 'Bundle', min: 350, max: 1000 },
  // Career packages (الانطلاق/المتكاملة/البريميوم) — replaced "وظيفتك علينا".
  { service: 'باقات التوظيف', min: 560, max: 1490 },
  // Rush delivery add-on (on top of base).
  { service: 'Rush add-on', min: 350, max: 400 },
  // Temporary 20%-off special offers (sale prices; originals shown as strikethrough reach 4500).
  { service: 'Special offer', min: 600, max: 3600 },
];

// Bare "ج" is the commonest EGP shorthand ("7000ج"). The old `ج\b` could NEVER match (\b is an
// ASCII word boundary and ج is not an ASCII word char), so prices like "7000ج" slipped the guard.
// Use a lookahead "not followed by another Arabic letter" so a standalone ج matches but the ج that
// starts جنيه/جميل/جديد doesn't (جنيه is already its own alternative, tried first).
const PRICE_REGEX = /(\d{2,5})\s*(?:جنيه|ج\.م|EGP|egp|le|ج(?![؀-ۿ]))/gi;
// Second price form: the Egyptian price preposition BEFORE the number ("بـ250", "ب 200").
// PRICE_REGEX only matches a number FOLLOWED by a currency word, so a haggled "خليها بـ180"
// carried no marker and slipped the discount floor entirely.
// No \b anywhere — it is an ASCII word boundary and never matches beside an Arabic letter
// (the same trap that made the original `ج\b` unable to ever fire).
// Verified against 15 real reply strings with zero false positives: "24 ساعة", "10 مواقع",
// "ترضى 100%" and the package menus are all untouched because none is preceded by بـ.
const PRICE_PREP_REGEX = /(?<![0-9])بـ?\s*(\d{2,5})(?![0-9])/g;
const FORBIDDEN_PHRASES = [
  'مضمون 100%', // Cannot guarantee outcomes
  'وظيفة مضمونة',
  'وظيفتك مضمونة',
  'قبول مضمون',
  'القبول مضمون',
  'مضمون القبول',
  'مؤكد القبول',
  'guaranteed job',
  'وظيفة فورية',
];

// Garbage/nonsense patterns that low-quality fallback models leak to customers. Kept literal and
// specific (mostly second-person/meta constructions) so they don't false-positive on the AI
// empathetically echoing a customer's words. Any match blocks the reply → routed to a human.
const QUALITY_BLOCK_PATTERNS: RegExp[] = [
  // leaked prompt scaffolding / meta-text (model echoing its own instructions)
  /هذا ردّ?ي|هاد[يى] رسالة|رسالة محددة جدا|الرد المقترح|الردّ? بتاعي|رسالتي ليك|دي رسالتي/,
  /here is my (response|reply)|as an ai\b|as a language model|system prompt/i,
  /shouldAutoSend|conversationStage|emotionalTone|suggestedAction/,
  /^\s*[{[]|```/, // JSON / code-fence leak
  // unfilled template placeholders that should have been substituted
  /\[اسمك\]|\[الاسم\]|\[النوع|\[الباقة\]|\[السعر\]|\[name\]/i,
  // second-person insults toward the customer
  /مش عارف تفهم|متفهمش إيه|مبتفهمش|إنت غبي|انت غبي|اخرس|اسكت|مفيش فايدة منك/,
  // impossible physical-action instructions to a text customer
  /هز[ّيى]?\s*رأس|هز[ّيى]?\s*راس|بص في المراي|انظر في المرآة/,
];

const ABSOLUTE_MIN_PRICE = 100;

/**
 * DISCOUNT FLOOR (2026-08-04) — enforced in CODE, not just in the prompt.
 *
 * The AI was given authority to discount on its own down to 20% off / never below 200 EGP, so it
 * can close a 1am price objection with no human to approve anything. That floor lived ONLY as a
 * sentence in the system prompt, which an LLM can ignore — and a haggling customer overnight is
 * exactly the pressure that makes it ignore one. The old floor of 100 would have passed it.
 *
 * The catalog has NO legitimate price between 151 and 199 (the cheapest item is the 150 EGP
 * CV edit; the next is the 200 EGP Standard CV), so that band is a dead zone and blocking it
 * costs nothing. Below 200 the only allowed value is therefore exactly 150.
 *
 * A blocked reply is not sent: it routes to a human and the client gets the holding line, so the
 * failure mode is a delayed answer rather than money given away.
 */
const MIN_QUOTABLE_PRICE = 200;
const ALLOWED_BELOW_MIN = new Set([150]); // تعديل/تحسين سيرة موجودة
// Raised 2000 -> 4500: official guide now includes "وظيفتك علينا" Premium (3500) and the
// Company Branding offer (3600, original price 4500 shown as strikethrough). Below this the
// AI was silently blocked from ever quoting the flagship/high-tier packages.
const ABSOLUTE_MAX_PRICE = 4500;

// Official payment wallet / InstaPay phone numbers — the ONLY phone numbers allowed to
// appear in an AI reply. Any OTHER Egyptian mobile (e.g. a wrong number pasted into custom
// instructions, a starred example, or echoed from chat history) gets the reply BLOCKED and
// routed to a moderator instead of being sent to the client.
const ALLOWED_PAYMENT_PHONES = ['01029010778', '01065236963'];
// Egyptian mobile: 010/011/012/015 + 8 digits, tolerant of spaces/dashes between digits.
// (Dots were dropped as a separator — they let a dotted DATE RANGE like "2026.01.05 - 2026.02.10"
// collapse into a false 11-digit "payment number" and wrongly block legit replies.)
const EG_MOBILE_REGEX = /0[\s-]*1[\s-]*[0125](?:[\s-]*\d){8}/g;

// Normalize Arabic-Indic (٠-٩) and Extended Arabic-Indic/Persian (۰-۹) digits to ASCII so a wrong
// wallet number written in Arabic numerals (e.g. ٠١٥٥٠٣٦٣٧٣٨) can't slip past the ASCII-only
// EG_MOBILE_REGEX. Pure digit remapping — adds no false positives.
function toAsciiDigits(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
  flaggedPrice?: number;
  flaggedPhrase?: string;
}

/**
 * Validate an AI-generated reply before sending it to the client.
 * Returns ok=false if any unsafe content is detected.
 */
export function validateAiReply(reply: string): GuardResult {
  if (!reply || reply.trim().length === 0) {
    return { ok: false, reason: 'empty_reply' };
  }

  // Normalize Arabic-Indic digits (٠-٩→0-9) and the Arabic percent (٪→%) ONCE, then run every
  // content check against the normalized text. Otherwise a hallucinated price/claim written in
  // Arabic numerals ("٩٩٩٩ جنيه", "مضمون ١٠٠٪") bypasses the ASCII-only regexes entirely.
  const asciiReply = toAsciiDigits(reply).replace(/٪/g, '%');

  // 1. Check forbidden absolute claims
  const lower = asciiReply.toLowerCase();
  for (const phrase of FORBIDDEN_PHRASES) {
    if (lower.includes(phrase.toLowerCase())) {
      return { ok: false, reason: 'forbidden_claim', flaggedPhrase: phrase };
    }
  }

  // 2. Check prices are within reasonable range.
  //    Both price forms: "250 جنيه" (marker after) and "بـ250" (preposition before).
  const matches = [
    ...asciiReply.matchAll(PRICE_REGEX),
    ...asciiReply.matchAll(PRICE_PREP_REGEX),
  ];
  for (const m of matches) {
    const price = parseInt(m[1], 10);
    if (isNaN(price)) continue;
    if (price < ABSOLUTE_MIN_PRICE || price > ABSOLUTE_MAX_PRICE) {
      return { ok: false, reason: 'price_out_of_range', flaggedPrice: price };
    }
    // Enforce the discount floor the prompt asks for (see MIN_QUOTABLE_PRICE above).
    if (price < MIN_QUOTABLE_PRICE && !ALLOWED_BELOW_MIN.has(price)) {
      return { ok: false, reason: 'price_below_discount_floor', flaggedPrice: price };
    }
  }

  // 3. Payment phone numbers — only the official wallet/InstaPay numbers may appear.
  // Blocks wrong/hallucinated payment numbers regardless of their source (uses the same
  // Arabic-Indic-normalized text so a wrong number typed as ٠١٠… can't bypass the ASCII regex).
  for (const m of asciiReply.matchAll(EG_MOBILE_REGEX)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length === 11 && !ALLOWED_PAYMENT_PHONES.includes(digits)) {
      return { ok: false, reason: 'unknown_payment_number', flaggedPhrase: digits };
    }
  }

  // 3b. Quality / nonsense guard — the garbage classes a weak fallback model emits that the price /
  // phone checks miss: leaked prompt scaffolding, unfilled template placeholders, second-person
  // insults toward the customer, and impossible physical-action instructions. Patterns are kept
  // specific/literal to avoid false-positives; a blocked reply is routed to a human (not sent).
  for (const re of QUALITY_BLOCK_PATTERNS) {
    const hit = asciiReply.match(re);
    if (hit) {
      return { ok: false, reason: 'quality_block', flaggedPhrase: (hit[0] || '').slice(0, 40) };
    }
  }

  // 4. Length sanity check (AI hallucinating long irrelevant content)
  // Raised 1500 -> 2000: allow longer AI replies (rich package/pricing answers).
  // Note: moderator-typed messages are NOT gated by this (separate path, up to WhatsApp's 4096 max).
  if (reply.length > 2000) {
    return { ok: false, reason: 'reply_too_long' };
  }

  return { ok: true };
}

export { ALLOWED_PRICE_RANGES };
