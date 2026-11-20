/**
 * Job-post checks that never trust the model (brief §5 step 3, guardrails G2 and G8):
 *  - the apply email must appear verbatim in the post (case-insensitive, invisible chars removed);
 *  - its domain must have a usable MX record (5 s timeout; a failure is reported, never thrown);
 *  - the post must not ask applicants for money.
 */
import { promises as dns } from 'node:dns';
import { normalizeText } from '@/lib/funnel/arabic';

// ── Emails ─────────────────────────────────────────────────────────────────────

/** Bidi marks and zero-width characters ride along in anything pasted or forwarded. */
const INVISIBLE = /[​-‏؜﻿‪-‮⁦-⁩]/g;

/**
 * A whole mailbox token only. The lookbehind refuses a match that starts in the middle of a
 * longer token (`jobs!hr@x.com` must NOT yield `hr@x.com` — a different mailbox), and the
 * lookahead refuses one that continues (`a@b.com@c.org`). Malformed text yields no address,
 * so the post is flagged instead of sending to a shorter guess.
 */
const EMAIL_RE = /(?<![a-z0-9._%+\-!#$&'*/=?^`{|}~@])[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,24}(?![a-z0-9@_-]|\.[a-z0-9])/g;

/** Canonical form used for comparing and storing an address (the HR inbox key). */
export function normalizeEmail(raw: string): string {
  return raw.normalize('NFKC').replace(INVISIBLE, '').trim().toLowerCase().replace(/^[<(\["'\s]+|[>)\]"'.,;:\s]+$/g, '');
}

/** Every address written in the text, normalised, de-duplicated, in order of appearance. */
export function findEmailsInText(rawText: string): string[] {
  const cleaned = rawText.normalize('NFKC').replace(INVISIBLE, '').toLowerCase();
  const seen = new Set<string>();
  for (const m of cleaned.matchAll(EMAIL_RE)) {
    const e = normalizeEmail(m[0]).replace(/\.+$/, '');
    if (e.includes('..')) continue;
    seen.add(e);
  }
  return [...seen];
}

/** G2, first half: the address must be in the post itself — never inferred or "fixed". */
export function isEmailVerbatim(email: string | null | undefined, rawText: string): boolean {
  if (!email) return false;
  return findEmailsInText(rawText).includes(normalizeEmail(email));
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
  { re: new RegExp(` ${AR_PREFIX}رسوم (?:ال)?(?:تقديم|تسجيل|اشتراك|تدريب|اداريه|كشف|ملف|انضمام|مقابله|رمزيه|استلام)`, 'g'), label: 'رسوم' },
  { re: new RegExp(` ${AR_PREFIX}مصاريف (?:ال)?(?:تدريب|ملف|اداريه|تسجيل|اشتراك|كورس|كشف|تقديم)`, 'g'), label: 'مصاريف' },
  { re: / (?:ادفع|يدفع|تدفع|دفع|سداد|تحويل) (?:مبلغ|(?:ال)?رسوم|(?:ال)?اشتراك|تامين)/g, label: 'دفع مبلغ' },
  { re: / مبلغ (?:تامين|رمزي|التسجيل|الاشتراك)/g, label: 'مبلغ' },
  { re: / (?:فودافون|اورنج|اتصالات|وي) كاش/g, label: 'محفظة كاش' },
  { re: / (?:انستا ?باي|instapay)/g, label: 'انستاباي' },
  { re: / (?:registration|application|training|processing|admin|administrative|joining|interview|onboarding) fees?(?: |$)/g, label: 'fee' },
  { re: / pay (?:a |an |the )?(?:fee|fees|deposit|amount|to apply)/g, label: 'pay' },
  { re: / (?:refundable|security) deposit/g, label: 'deposit' },
  { re: / vodafone cash/g, label: 'vodafone cash' },
];

/** A match is ignored when one of these appears within the few words before it. */
const NEGATIONS = / (?:لا|بدون|مفيش|من غير|دون|مجانا|مجاني|ببلاش|no|without|free of|zero|never|not) /;

export interface MoneyRequestResult {
  found: boolean;
  matches: string[];
}

export function detectMoneyRequest(rawText: string): MoneyRequestResult {
  const t = ` ${normalizeText(rawText).replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()} `;
  const matches: string[] = [];
  for (const { re, label } of MONEY_PATTERNS) {
    for (const m of t.matchAll(re)) {
      const before = ` ${t.slice(Math.max(0, (m.index ?? 0) - 24), m.index ?? 0)} `;
      if (NEGATIONS.test(before)) continue;
      matches.push(label);
      break;
    }
  }
  return { found: matches.length > 0, matches };
}
