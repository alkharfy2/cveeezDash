/**
 * B6 — the automatic checks that replace moderator job review (DECISIONS #27; PLAN.md v1.4 B6, S11).
 *
 * ONE table decides what every parser flag and every address does to a job. It runs at intake and
 * again right before a send, so a job that changed (or a list that grew) is re-judged.
 *
 *   drop                 — never shown, never sent (fee/scam, or nothing to apply to)
 *   hold                 — not delivered to anyone until a later parse succeeds (truncated / parse_failed)
 *   kit                  — no usable email: the customer applies on the site with Sanad's tailored file
 *   email_needs_approval — email channel, but each send needs the customer's explicit OK (never autopilot)
 *   email_auto           — email channel with curated recruitment authority; autopilot may send (J2 rules apply)
 */
import type { SanadJobFlag } from './parse';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { normalizeEmail } from './verify';

export interface RouteSafetyEvidence {
  flags?: readonly string[]; reasons?: readonly string[];
  applyEmail?: string | null; applyUrl?: string | null;
}
/** New member summaries carry everything needed; only old/incomplete drops need posting reads. */
export function needsSafetyEvidence(member: RouteSafetyEvidence & { disposition?: unknown }): boolean {
  return member.disposition === 'drop' && !(Array.isArray(member.flags) && Array.isArray(member.reasons)
    && Object.hasOwn(member, 'applyEmail') && Object.hasOwn(member, 'applyUrl'));
}
/** Only an identical application route correlates safety evidence across vacancy members. */
export function hasCorrelatedSafetyConflict(candidate: RouteSafetyEvidence, members: readonly RouteSafetyEvidence[]): boolean {
  const route = (url: string | null | undefined) => {
    try { const parsed = new URL(url!); parsed.hash = ''; return parsed.href; } catch { return null; }
  };
  const email = candidate.applyEmail ? normalizeEmail(candidate.applyEmail) : null;
  const url = route(candidate.applyUrl);
  return members.some(member => [...(member.flags ?? []), ...(member.reasons ?? [])]
    .some(flag => flag === 'fee_request' || flag === 'scam_signals')
    && (!!email && !!member.applyEmail && email === normalizeEmail(member.applyEmail)
      || !!url && url === route(member.applyUrl)));
}

/** Revalidate legacy member summaries against their dropped postings at reserve/transport time. */
export async function hasStoredSafetyConflict(db: Firestore, tx: Transaction, candidate: RouteSafetyEvidence, vacancyId: string,
  knownMembers?: Record<string, RouteSafetyEvidence & { disposition?: string }>): Promise<boolean> {
  const members = knownMembers ?? (await tx.get(db.doc(`sanad_vacancies/${vacancyId}`))).data()?.members ?? {};
  const list = Object.values(members) as (RouteSafetyEvidence & { disposition?: string })[];
  const dropped = Object.keys(members).filter(id => needsSafetyEvidence(members[id]));
  if (dropped.length > 10) return true;
  const snapshots = dropped.length ? await tx.getAll(...dropped.map(id => db.doc(`sanad_postings/${id}`))) : [];
  return hasCorrelatedSafetyConflict(candidate, [candidate, ...list, ...snapshots.flatMap(s => s.exists ? [s.data()!] : [])]);
}

export type JobDisposition = 'drop' | 'hold' | 'kit' | 'email_needs_approval' | 'email_auto';

export type CheckReason =
  | 'fee_request' | 'scam_signals' | 'truncated' | 'parse_failed'
  | 'email_ambiguous' | 'publisher_address' | 'role_address' | 'generic_address' | 'free_mail'
  | 'confidential_employer' | 'no_recruitment_authority' | 'not_fresh' | 'no_apply_route'
  | 'mx_failed' | 'mx_unknown' | 'deobfuscated' | 'not_apply_address' | 'no_apply_context' | 'ocr_text';

/** Job boards and aggregators: an address on these is their helpdesk, never an employer's inbox (X3). */
export const PUBLISHER_DOMAINS: readonly string[] = [
  'wuzzuf.net', 'wuzzuf.com', 'forasna.com', 'tanqeeb.com', 'bayt.com', 'bayt.net', 'bebee.com', 'trabajo.org',
  'linkedin.com', 'indeed.com', 'glassdoor.com', 'jooble.org', 'talent.com', 'recruit.net', 'accaglobal.com',
  'dubizzle.com.eg', 'olx.com.eg', 'akhtaboot.com', 'naukrigulf.com', 'gulftalent.com', 'laimoon.com', 'drjobs.ae',
  'workable.com', 'jobzella.com', 'careerjet.com', 'ziprecruiter.com', 'monster.com', 'simplyhired.com',
  'google.com', 'facebook.com', 'telegram.org', 't.me', 'whatsapp.com', 'labour.gov.eg',
];

/** Personal mailbox providers — a real employer may use one, but it proves nothing. */
export const FREE_MAIL_DOMAINS: readonly string[] = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com', 'hotmail.com',
  'hotmail.co.uk', 'outlook.com', 'outlook.sa', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com',
  'protonmail.com', 'proton.me', 'mail.com', 'gmx.com', 'yandex.com', 'mail.ru', 'zoho.com',
  'pm.me', 'gmx.net', 'yahoo.fr', 'yahoo.de', 'yahoo.es', 'tutanota.com', 'tuta.io', 'hey.com', 'qq.com', '163.com',
];

/** Local parts that are never an application inbox. */
const ROLE_LOCALS = /^(?:support|abuse|no-?reply|do-?not-?reply|donotreply|billing|help|helpdesk|mailer-daemon|postmaster|webmaster|privacy|legal|security|unsubscribe|newsletter|notifications?|press|media|pr|investors?|ir|complaints?|feedback|orders?|booking|reservations?|customerservice|customer-?care)$/i;
/** Local parts that MAY be an application inbox at a small company, but need the customer's OK. */
const GENERIC_LOCALS = /^(?:info|contact|admin|office|mail|sales|marketing|hello|inquiries|enquiries)$/i;

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

/** True when `domain` is `base` or a subdomain of it. */
export function domainWithin(domain: string, base: string): boolean {
  const d = domain.toLowerCase();
  const b = base.toLowerCase().replace(/^www\./, '');
  return d === b || d.endsWith(`.${b}`);
}

const within = (domain: string, list: readonly string[]) => list.some((b) => domainWithin(domain, b));

/** URL shorteners: the destination is invisible to the customer and to every other check, so a
 * shortened link is never handed out as an apply route (audit B15). */
export const URL_SHORTENER_DOMAINS: readonly string[] = [
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'rb.gy', 'is.gd', 'buff.ly', 'cutt.ly', 'tiny.cc',
  'shorturl.at', 'rebrand.ly', 'bl.ink', 'ow.ly', 'bit.do', 'mcaf.ee', 's.id', 'short.io', 'trib.al',
];

/** A public web URL that is safe to RECORD (never fetched): http or https, a real hostname, not
 * an IP or localhost, no embedded credentials. Used for metadata such as an employer's own
 * website, whose host feeds employer-domain corroboration — it is never handed to a customer. */
export function isValidPublicUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || host === 'localhost' || host.endsWith('.local')) return false;
    if (/^\d+(?:\.\d+){3}$/.test(host) || host.includes(':')) return false;
    return true;
  } catch {
    return false;
  }
}

/** A link we could hand the customer: https only, a real hostname, not an IP or localhost, no
 * embedded credentials, and not a URL shortener. Never fetched. (B15: plain http was previously
 * accepted and delivered in the kit; it is refused now.) */
export function isValidApplyUrl(url: string | null | undefined): boolean {
  if (!isValidPublicUrl(url)) return false;
  const u = new URL(url!);
  if (u.protocol !== 'https:') return false;
  return !within(u.hostname.toLowerCase(), URL_SHORTENER_DOMAINS);
}

export interface JobCheckInput {
  flags: readonly SanadJobFlag[];
  /** The recipient decided by `decideRecipient` — never rebuilt here. */
  applyEmail: string | null;
  applyUrl: string | null;
  confidential: boolean;
  /** Domains known to belong to this vacancy's canonical employer (B5). */
  employerDomains: readonly string[];
  /** Only curatedKnown establishes independent trust; poster-supplied job-page links do not. */
  corroboration: { sameDomainJobPage: boolean; curatedKnown: boolean };
  /** From `judgeFreshness`. A stale or undated job is never offered as fresh nor auto-sent. */
  fresh: boolean;
  /** MX lookup of the apply domain (review P4). Only 'ok' can auto-send; 'fail' removes the email channel. */
  mx: 'ok' | 'fail' | 'unknown';
  /** The address only exists after code de-obfuscation — never autopilot (review G1). */
  deobfuscated: boolean;
  /**
   * What the text right before the address says it is for (review P2): 'positive' = CV/apply wording,
   * 'negative' = press/enquiries/support wording (nearest wins), 'none' = nothing either way.
   */
  applyContext: 'positive' | 'negative' | 'none';
}

export interface JobCheckResult {
  disposition: JobDisposition;
  channel: 'email' | 'site' | null;
  /** Every reason that applied, for the audit log (K3 samples these). */
  reasons: CheckReason[];
}

const EMAIL_AMBIGUITY: readonly SanadJobFlag[] = ['email_not_verbatim', 'malformed_email', 'multiple_emails', 'other_at_signs'];

export function checkJob(input: JobCheckInput): JobCheckResult {
  const reasons: CheckReason[] = [];
  const has = (f: SanadJobFlag) => input.flags.includes(f);
  const siteOk = isValidApplyUrl(input.applyUrl);
  const kitOrDrop = (): JobCheckResult =>
    siteOk ? { disposition: 'kit', channel: 'site', reasons } : { disposition: 'drop', channel: null, reasons: [...reasons, 'no_apply_route'] };

  // 1. Money or scam → drop, whatever else is true.
  if (has('fee_request')) reasons.push('fee_request');
  if (has('scam_signals')) reasons.push('scam_signals');
  if (reasons.length) return { disposition: 'drop', channel: null, reasons };

  // 2. An incomplete parse is held: nobody gets it until a later parse succeeds.
  if (has('truncated')) reasons.push('truncated');
  if (has('parse_failed')) reasons.push('parse_failed');
  if (reasons.length) return { disposition: 'hold', channel: null, reasons };

  if (!input.fresh) reasons.push('not_fresh');

  // 3. Any address ambiguity → no email channel (a missing email alone never manufactures a site job:
  //    the site link must exist on its own).
  if (EMAIL_AMBIGUITY.some(has) || !input.applyEmail) {
    if (EMAIL_AMBIGUITY.some(has)) reasons.push('email_ambiguous');
    return kitOrDrop();
  }

  const email = input.applyEmail;
  const domain = domainOf(email);
  const local = email.slice(0, email.lastIndexOf('@'));

  // 4. Not an application inbox at all: a job board's helpdesk (X3), a role mailbox, an address the post
  //    labels for something else (P2), or a domain that can't receive mail (P4).
  if (within(domain, PUBLISHER_DOMAINS)) { reasons.push('publisher_address'); return kitOrDrop(); }
  if (ROLE_LOCALS.test(local)) { reasons.push('role_address'); return kitOrDrop(); }
  if (input.applyContext === 'negative') { reasons.push('not_apply_address'); return kitOrDrop(); }
  if (input.mx === 'fail') { reasons.push('mx_failed'); return kitOrDrop(); }

  // 5. Email channel. Auto-send needs everything below; otherwise each send needs the customer's OK.
  if (input.mx !== 'ok') reasons.push('mx_unknown');
  if (input.deobfuscated) reasons.push('deobfuscated');
  if (has('ocr_text')) reasons.push('ocr_text');
  if (input.applyContext !== 'positive') reasons.push('no_apply_context');
  if (GENERIC_LOCALS.test(local)) reasons.push('generic_address');
  const freeMail = within(domain, FREE_MAIL_DOMAINS);
  if (freeMail) reasons.push('free_mail');
  if (input.confidential) reasons.push('confidential_employer');
  const ownsDomain = !freeMail && input.employerDomains.some((d) => domainWithin(domain, d));
  if (!ownsDomain || !input.corroboration.curatedKnown) reasons.push('no_recruitment_authority');

  const auto = reasons.length === 0;
  return { disposition: auto ? 'email_auto' : 'email_needs_approval', channel: 'email', reasons };
}
