/**
 * Job-post checks that never trust the model (brief §5 step 3, guardrails G2 and G8):
 *  - the apply email must appear in the post as a complete, strictly valid mailbox token;
 *  - its domain must have a usable MX record (5 s timeout; a failure is reported, never thrown);
 *  - the post must not ask applicants for money.
 */
import { promises as dns } from 'node:dns';
import { normalizeText } from '@/lib/funnel/arabic';

// ── Emails ─────────────────────────────────────────────────────────────────────

/*
 * TOKENISE, THEN VALIDATE THE WHOLE TOKEN. Three rounds of hostile review broke a
 * find-anywhere regex the same way each time: it carved a valid mailbox out of a longer
 * malformed one (`jobs!hr@x.com`, `hr@x.com..evil.org`, `"hr@x.com"@evil.org`,
 * `hr@x.com%evil.org`, `ｈｒ＠x.com` after NFKC, `h​r@x.com` after stripping invisibles).
 * Each of those is a DIFFERENT recipient. So:
 *  1. split only at characters that can never be inside an unquoted mailbox;
 *  2. peel only what can't change the mailbox: invisible characters at the edges, trailing
 *     sentence punctuation, and matched wrapper pairs ("…", «…», *…*);
 *  3. the remaining token must match a strict ASCII mailbox from its first to its last
 *     character. Anything else that looks like an address is reported as malformed and yields
 *     NOTHING — the post is flagged for a moderator, never sent to a guess.
 * No NFKC and no removal of interior characters: the text is never rewritten before matching.
 */

/** Unicode format characters: zero-width chars, bidi marks, word joiner, BOM… */
const FORMAT_CHAR = /\p{Cf}/u;

/*
 * Two levels of splitting (round 8 broke single-level splitting with RFC comments and
 * quoted local parts, e.g. `hr@acme.com(note).evil.org` really goes to acme.com.evil.org):
 *  - CHUNKS: real spaces only, listed explicitly (JS `\s` also matches the invisible U+FEFF,
 *    which would split `h﻿r@x.com`). Unicode space separators (NBSP…) are word
 *    boundaries, as every reader treats them.
 *  - Inside a chunk, SUB_SEPARATORS: RFC 5322 specials that never appear in an unquoted
 *    mailbox and are not comment or quote syntax: `< > [ ] , ; :`. Parentheses and quotes
 *    are NOT split on: they are peeled at the edges only, and anywhere else they make the
 *    token malformed. Atext (`| { } ! / %` …) is never split on.
 * Internationalised (non-ASCII) mailboxes are unsupported.
 */
const SPACE_CLASS = '\\t\\n\\v\\f\\r\\p{Zs}\\u2028\\u2029';
const CHUNKS = new RegExp(`[${SPACE_CLASS}]+`, 'u');
/** List and label separators only (`a@x.com,b@x.com`, `mailto:`, `Email:`). */
const SUB_SEPARATORS = /[,;:]+/;

/**
 * An ASCII `"` followed by an @ — directly, after spaces, or after a `(comment)` — is
 * quoted-local syntax. Anything visible inside the quotes may not be the real mailbox, and
 * escaped quotes make the span impossible to delimit safely, so the whole post yields NO
 * address and is flagged.
 */
const QUOTE_BEFORE_AT = new RegExp(`"(?:[${SPACE_CLASS}]|\\([^()]*\\))*[@\\uFF20\\uFE6B]`, 'u');

/*
 * Edge peeling (round 9: a peel must never cut a token that continues):
 *  - LEADING: only non-ASCII punctuation/symbols/marks/format chars («, “, ✉, U+FE0F, RLM)
 *    and the ASCII OPENERS `( [ < "`. Never `.` or other ASCII: `.recruit@x.com` is malformed.
 *  - TRAILING: sentence punctuation `. ! ? , ; :`, the ASCII CLOSERS `) ] > "`, and non-ASCII
 *    punctuation/symbols/format chars (…, ، , ؟, », ”). Never an opener: `hr@x.com(` is
 *    malformed, because `hr@x.com(note).evil.org` is a different domain.
 *  - Trailing combining marks are NOT peeled: they render onto the domain's last letter.
 * A bracket or quote left INSIDE the token makes it malformed.
 */
const NON_ASCII = '(?![\\u0000-\\u007F])';
const LEAD_PEEL = new RegExp(`^(?:[(\\[<"]|${NON_ASCII}[\\p{P}\\p{S}\\p{M}\\p{Cf}])+`, 'u');
const TRAIL_PEEL = new RegExp(`(?:[.!?,;:)\\]>"]|${NON_ASCII}[\\p{P}\\p{S}\\p{Cf}])+$`, 'u');

/** A social-media handle (no dots: `@evil.org` is not a handle). */
const HANDLE_ONLY = /^@[A-Za-z0-9_]{1,30}$/;

/**
 * ASCII-atext wrappers, removed only as a matched pair around the whole token (the literal is
 * invalid anyway, because the domain can't end with them). `_` is NOT a wrapper:
 * `_hr@x.com_` could mean `_hr@x.com` or `hr@x.com`, so it stays malformed.
 */
const WRAPPER_PAIRS: Record<string, string> = { "'": "'", '*': '*', '~': '~', '`': '`' };

/** Anything that signals "this token is meant to be an address", including look-alike @s. */
const AT_SIGN = /[@＠﹫]/;
const AT_SIGNS_GLOBAL = /[@＠﹫]/g;

/** How many @-like characters the text holds. Auto-fill needs exactly one (see parse.ts). */
export function countAtSigns(rawText: string): number {
  return rawText.match(AT_SIGNS_GLOBAL)?.length ?? 0;
}

const LOCAL = '[A-Za-z0-9_%+-]+(?:\\.[A-Za-z0-9_%+-]+)*';
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const TLD = '(?:[A-Za-z]{2,24}|xn--[A-Za-z0-9](?:[A-Za-z0-9-]{0,57}[A-Za-z0-9])?)';
/** Case-insensitive: DNS ignores case (`XN--P1AI`); the local part is returned as written anyway. */
const MAILBOX_RE = new RegExp(`^(${LOCAL})@((?:${LABEL}\\.)+${TLD})$`, 'i');

/**
 * The mailbox if `token` is EXACTLY one strictly valid address, else null. The local part is
 * kept as written (it may be case-sensitive); the domain is lower-cased (DNS is not).
 */
export function parseMailbox(token: string): string | null {
  if (token.length > 254) return null;
  const m = MAILBOX_RE.exec(token);
  if (!m || m[1].length > 64) return null;
  return `${m[1]}@${m[2].toLowerCase()}`;
}

function peel(token: string): string {
  let t = token;
  for (let i = 0; i < 6; i++) {
    const before = t;
    t = t.replace(LEAD_PEEL, '').replace(TRAIL_PEEL, '');
    const close = WRAPPER_PAIRS[t[0]];
    if (close && t.length > 2 && t.endsWith(close)) t = t.slice(1, -1);
    if (t === before) break;
  }
  return t;
}

/** Strip only invisible format characters at the edges (for a model's proposed address). */
export function trimFormatEdges(s: string): string {
  return s.replace(/^[\p{Cf}\s]+|[\p{Cf}\s]+$/gu, '');
}

export interface EmailScan {
  /** Valid mailboxes as written (domain lower-cased), de-duplicated, in order of appearance. */
  emails: string[];
  /** Address-like tokens that failed validation (at most 5, each cut to 100 chars). */
  malformed: string[];
}

export function scanEmails(rawText: string): EmailScan {
  const emails: string[] = [];
  const malformed: string[] = [];
  const quoted = QUOTE_BEFORE_AT.exec(rawText);
  if (quoted) {
    malformed.push(rawText.slice(Math.max(0, quoted.index - 60), quoted.index + 40));
    return { emails, malformed };
  }
  for (const chunk of rawText.split(CHUNKS)) {
    if (!AT_SIGN.test(chunk)) continue;
    for (const raw of chunk.split(SUB_SEPARATORS)) {
      if (!AT_SIGN.test(raw)) continue;
      const t = peel(raw);
      if (t.length === 0 || HANDLE_ONLY.test(t)) continue;
      const mailbox = FORMAT_CHAR.test(t) ? null : parseMailbox(t);
      if (mailbox) {
        if (!emails.includes(mailbox)) emails.push(mailbox);
      } else if (malformed.length < 5) {
        malformed.push(t.slice(0, 100));
      }
    }
  }
  return { emails, malformed };
}

/** Every valid mailbox written in the text (see `scanEmails`). */
export function findEmailsInText(rawText: string): string[] {
  return scanEmails(rawText).emails;
}

/**
 * G2, first half: `email` must itself be one strictly valid mailbox, and that exact mailbox
 * (local part case-sensitive) must be written in the post. Used again at dispatch.
 */
export function isEmailVerbatim(email: string | null | undefined, rawText: string): boolean {
  if (!email) return false;
  const mailbox = parseMailbox(trimFormatEdges(email));
  return mailbox !== null && findEmailsInText(rawText).includes(mailbox);
}

/**
 * The HR-inbox KEY for caps, de-duplication and fingerprints: a validated mailbox,
 * lower-cased. Never used to choose or rewrite a recipient.
 */
export function normalizeEmail(mailbox: string): string {
  return mailbox.trim().toLowerCase();
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(at + 1) : null;
}

// ── MX ─────────────────────────────────────────────────────────────────────────

export type MxReason = 'ok' | 'no_mx' | 'null_mx' | 'nxdomain' | 'timeout' | 'error';

export interface MxResult {
  ok: boolean;
  reason: MxReason;
  hosts: string[];
  checkedAt: string;
}

export interface MxDeps {
  resolveMx?: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
  timeoutMs?: number;
  now?: () => Date;
}

/** G2, second half. Resolves to a result in every case — a DNS failure is shown, not thrown. */
export async function checkMx(domain: string, deps: MxDeps = {}): Promise<MxResult> {
  const resolveMx = deps.resolveMx ?? ((d: string) => dns.resolveMx(d));
  const timeoutMs = deps.timeoutMs ?? 5_000;
  const checkedAt = (deps.now ?? (() => new Date()))().toISOString();
  const done = (ok: boolean, reason: MxReason, hosts: string[] = []): MxResult => ({ ok, reason, hosts, checkedAt });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); }),
    ]);
    if (records === 'timeout') return done(false, 'timeout');
    const hosts = records.map((r) => r.exchange.replace(/\.$/, '').toLowerCase()).filter(Boolean);
    // RFC 7505 "null MX": a single record with an empty exchange = the domain takes no mail.
    if (records.length > 0 && hosts.length === 0) return done(false, 'null_mx');
    if (hosts.length === 0) return done(false, 'no_mx');
    return done(true, 'ok', hosts);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOTFOUND' || code === 'NXDOMAIN') return done(false, 'nxdomain');
    if (code === 'ENODATA') return done(false, 'no_mx');
    return done(false, 'error');
  } finally {
    clearTimeout(timer);
  }
}

// ── Money requests (G8) ───────────────────────────────────────────────────────

/**
 * Patterns are matched on `normalizeText` output padded with spaces, so a word boundary is a
 * space (JS `\b` doesn't work on Arabic letters). Normalised spellings: ة→ه, أ/إ/آ→ا, ى→ي.
 */
// Bare «رسوم» / "deposit" are NOT patterns: accountant posts list «الرسوم الجمركية» and
// "bank deposits" as duties. Each pattern needs an applicant-pays context.
const AR_PREFIX = '(?:[وبل]?ال|[وبل])?';
const MONEY_PATTERNS: { re: RegExp; label: string }[] = [
  { re: / (?:ابعت|ارسل|مطلوب تحويل) (?:مبلغ )?\d+(?: \d+)* (?:جنيه|egp)(?= )/g, label: 'دفع مبلغ' },
  // «حول» also means about/around: require an explicit fee or transfer destination.
  { re: / حول (?:مبلغ )?\d+(?: \d+)* (?:جنيه|egp)(?= (?:رسوم|مصاريف|للتقديم|للتسجيل|علي (?:الرقم|رقم|حساب)|الي (?:الرقم|رقم|حساب)) )/g, label: 'دفع مبلغ' },
  { re: / (?:ال)?عموله (?:شهر|شهرين|نسبه) من (?:ال)?(?:مرتب|راتب)(?= )/g, label: 'عمولة' },
  { re: / (?:ال)?تامين (?:مسترد|قابل للاسترداد)(?= )/g, label: 'تأمين' },
  { re: new RegExp(` ${AR_PREFIX}رسوم (?:ال)?(?:تقديم|تسجيل|اشتراك|تدريب|كورس|دوره|معدات|زي|يونيفورم|طقم|كيت|اداريه|كشف|ملف|انضمام|مقابله|رمزيه|استلام)`, 'g'), label: 'رسوم' },
  { re: new RegExp(` ${AR_PREFIX}مصاريف (?:ال)?(?:تدريب|ملف|اداريه|تسجيل|اشتراك|كورس|كشف|تقديم)`, 'g'), label: 'مصاريف' },
  { re: / (?:ادفع|يدفع|تدفع|دفع|سداد|تحويل) (?:مبلغ|(?:ال)?رسوم|(?:ال)?اشتراك|تامين)/g, label: 'دفع مبلغ' },
  { re: / مبلغ (?:تامين|رمزي|التسجيل|الاشتراك)/g, label: 'مبلغ' },
  { re: / (?:فودافون|اورنج|اتصالات|وي) كاش/g, label: 'محفظة كاش' },
  // InstaPay salary payments and accounting duties are legitimate; require a request.
  { re: / (?:ادفع|هتدفع|حول|لازم تدفع|يدفع المتقدم|مطلوب دفع|مطلوب تحويل|عليك دفع|عليك تحويل) (?:\S+ ){0,6}(?:انستا ?باي|instapay)(?= )/g, label: 'انستاباي' },
  { re: / (?:رسوم|مصاريف) (?:\S+ ){0,4}(?:انستا ?باي|instapay)(?= )/g, label: 'انستاباي' },
  { re: /(?:^ (?:please )?| (?:candidates?|applicants?|you) (?:must|need to|have to|are required to) )(?:pay|send|transfer) (?:a payment|money|payment|funds|egp \d+|\d+ egp) (?:\S+ ){0,4}instapay(?= )/g, label: 'انستاباي' },
  // Fawry needs a payment request; the business name alone is not a fee.
  { re: /(?:^ تدفع| (?:ادفع|هتدفع|حول|لازم تدفع|يدفع المتقدم|مطلوب دفع|مطلوب تحويل|عليك دفع|عليك تحويل)) (?:\S+ ){0,6}(?:فوري|fawry)(?= )/g, label: 'فوري' },
  { re: / رسوم (?:\S+ ){0,4}(?:فوري|fawry)(?= )/g, label: 'فوري' },
  // Commission income and collection duties are legitimate; applicants paying it are not.
  { re: / (?:ادفع|هتدفع|لازم تدفع|عليك دفع|مطلوب دفع|يدفع المتقدم|يدفع مقدم الطلب) (?:ال)?عموله(?= )/g, label: 'عمولة' },
  // Bare «تدفع» can describe employer pay; require an application/hiring context.
  { re: /^ تدفع (?:ال)?عموله (?:للمكتب )?(?:عند التقديم|قبل (?:التعيين|التوظيف))(?= )/g, label: 'عمولة' },
  { re: / (?:ال)?عموله (?:\d+ (?:جنيه )?)?(?:مقدم(?:ا)?|قبل (?:التعيين|التوظيف)|يدفعها المتقدم)(?= )/g, label: 'عمولة' },
  { re: / (?:registration|application|training|course|processing|admin|administrative|joining|interview|onboarding|equipment|uniform|starter kit) fees?(?: |$)/g, label: 'fee' },
  { re: / (?:سعر|تكلفه|ثمن|تمن) (?:ال)?(?:كورس|دوره|تدريب|زي|يونيفورم|طقم|كيت)(?= )/g, label: 'تكلفة' },
  { re: / (?:ادفع|هتدفع|عليك دفع|مطلوب دفع) (?:تكلفه|ثمن|سعر) (?:ال)?(?:معدات|جهاز|موبايل|شريحه)(?= )/g, label: 'تكلفة' },
  // Buying equipment as a duty or supplying it as an employer is not an applicant purchase.
  { re: / (?:اشتري|عليك شرا|مطلوب شرا|لازم تشتري) (?:ال)?(?:معدات|زي|يونيفورم|طقم|كيت|جهاز|لابتوب|موبايل|شريحه)(?= )/g, label: 'شراء' },
  { re: / (?:purchase|buy) your own (?:equipment|uniform|laptop|starter kit)(?= )/g, label: 'purchase' },
  { re: / (?:candidates?|applicants?|you|trainees?) (?:must|need to|have to|are required to) (?:purchase|buy) (?:a |the |your own )?(?:equipment|uniform|laptop|starter kit)(?= )/g, label: 'purchase' },
  { re: /^ (?:please )?(?:purchase|buy) (?:a |the )?(?:equipment|uniform|laptop|starter kit) before (?:joining|starting)(?= )/g, label: 'purchase' },
  { re: /(?:^ (?:please )?pay| (?:candidates?|applicants?|you|trainees?) (?:must|need to|have to|are required to) pay) (?:the |your )?(?:training|course|equipment|uniform|starter kit) costs?(?= )/g, label: 'cost' },
  { re: / pay (?:a |an |the )?(?:fee|fees|deposit|amount|to apply)/g, label: 'pay' },
  // The APPLICANT pays an amount (reviews P3, Q1): "Candidates must pay EGP 300", «مطلوب دفع 500 جنيه».
  // Never the employer paying a salary ("We pay EGP 15000", «الشركة تدفع 15000») or "pay levels".
  { re: / (?:candidates?|applicants?|you|trainees?) (?:must|need to|needs to|have to|has to|are required to|is required to|will|should) pay /g, label: 'pay' },
  // A clause that STARTS with an order to pay: "Pay EGP 300 before your interview" (B3-R4) — not "We pay".
  { re: /^ (?:please )?pay (?:egp|usd|\d)/g, label: 'pay' },
  // Not the passive «يتم دفع 15000 جنيه كراتب» (B3-R4): that is the employer paying a salary.
  { re: / (?:ادفع|هتدفع|لازم تدفع|لازم يدفع|مطلوب دفع|المطلوب دفع|يجب دفع|عليك دفع) (?:\d|جنيه|مبلغ)/g, label: 'دفع مبلغ' },
  { re: / (?:ال)?رسوم (?:قدرها |قيمتها |بقيمه )?\d/g, label: 'رسوم' },
  { re: / (?:refundable|security) deposit/g, label: 'deposit' },
  { re: / vodafone cash/g, label: 'vodafone cash' },
];

/**
 * A negation only cancels a fee phrase it is attached to, inside the same clause: «بدون رسوم
 * تسجيل», "no application fees", «ولا توجد أي رسوم», "free of registration fees", or after it:
 * "registration fee is not required". An unrelated negation earlier in the post («بدون خبرة،
 * لازم تدفع رسوم ملف», "No experience. Pay a fee") never cancels it (review W4, 2026-11-21).
 */
const CLAUSE_SPLIT = /[.!?؟;؛,،:\n\r]+|\s[-–—]\s/u;
const NEGATION_WORDS = new Set(['لا', 'ولا', 'بلا', 'بدون', 'وبدون', 'مفيش', 'ومفيش', 'دون', 'غير', 'مجانا', 'مجاني', 'ببلاش', 'no', 'without', 'zero', 'never', 'not', 'free']);
/** Words allowed between a leading negation and the fee phrase. */
const LEAD_FILLERS = new Set(['توجد', 'يوجد', 'اي', 'هناك', 'فيه', 'من', 'اطلاقا', 'any', 'there', 'is', 'are', 'of', 'a', 'an', 'the']);
/** "fee is not required" / «الرسوم مش مطلوبه». */
const TRAIL_FILLERS = new Set(['is', 'are', 'will', 'be', 'هي', 'دي', 'ده']);
const TRAIL_NEGATIONS = new Set(['not', 'never', 'مش', 'غير', 'لا']);
const TRAIL_PREDICATES = new Set(['required', 'needed', 'charged', 'applicable', 'مطلوب', 'مطلوبه', 'ضروري', 'ضروريه', 'لازم']);

function negatedBefore(words: string[]): boolean {
  let i = words.length - 1;
  for (let skipped = 0; i >= 0 && LEAD_FILLERS.has(words[i]) && skipped < 3; skipped++) i--;
  if (i >= 0 && NEGATION_WORDS.has(words[i])) return true;
  // Only fee nouns may coordinate under one negation, never arbitrary intervening words.
  const before = words.slice(-14).join(' ');
  return /(?:^| )(?:no|without|zero|free of) (?:(?:registration|application|training|course|processing|admin|administrative|joining|interview|onboarding|equipment|uniform)(?: fees?)? (?:or|and) ){1,3}$/.test(before + ' ')
    || /(?:^| )(?:بدون|وبدون|بلا|دون|مفيش|ومفيش) (?:(?:(?:ال)?رسوم |(?:ال)?مصاريف )?(?:ال)?(?:تسجيل|تقديم|تدريب|كورس|اشتراك|ملف) (?:او|و) ){1,3}$/.test(before + ' ');
}

function negatedAfter(words: string[]): boolean {
  let i = 0;
  while (i < words.length && TRAIL_FILLERS.has(words[i]) && i < 2) i++;
  return TRAIL_NEGATIONS.has(words[i] ?? '') && TRAIL_PREDICATES.has(words[i + 1] ?? '');
}

export interface MoneyRequestResult {
  found: boolean;
  matches: string[];
}

export function detectMoneyRequest(rawText: string): MoneyRequestResult {
  const matches = new Set<string>();
  for (const clause of String(rawText ?? '').split(CLAUSE_SPLIT)) {
    const t = ` ${normalizeText(clause).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
    if (t.trim() === '') continue;
    for (const { re, label } of MONEY_PATTERNS) {
      if (matches.has(label)) continue;
      for (const m of t.matchAll(re)) {
        const start = m.index ?? 0;
        const before = t.slice(0, start).trim().split(' ').filter(Boolean);
        const after = t.slice(start + m[0].length).trim().split(' ').filter(Boolean);
        if (['عمولة', 'تأمين'].includes(label) && /(?:الشركه (?:بتدفع|تدفع|بتوفر|توفر)|(?:تدفع|بتدفع) الشركه|ندفع|بندفع)$/.test(before.join(' '))) continue;
        // A quoted course/uniform price can be an employer-funded benefit.
        if (label === 'تكلفة' && (/(?:الشركه|صاحب العمل) (?:بتتحمل|تتحمل|بتدفع|تدفع|يسدد|بيسدد)$/.test(before.join(' '))
          || /^(?:علي (?:حساب |نفقه )?(?:الشركه|صاحب العمل)|تتحمله الشركه)/.test(after.join(' ')))) continue;
        // Cost nouns can follow a negated payment verb: «لا تدفع تكلفة الدورة».
        const negationBefore = ['تكلفة', 'عمولة', 'تأمين'].includes(label) && /^(?:ادفع|هتدفع|تدفع|دفع)$/.test(before[before.length - 1] ?? '')
          ? before.slice(0, -1) : before;
        if (negatedBefore(negationBefore) || negatedAfter(after)) continue;
        matches.add(label);
        break;
      }
    }
  }
  return { found: matches.size > 0, matches: [...matches] };
}
