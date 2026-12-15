/**
 * B4 + B6 for one posting, code only (no LLM): RawPosting → what Sanad knows about it, and what the
 * checks allow. The LLM parse (B0) is added only for jobs about to be shown or applied to.
 */
import type { RawPosting } from '../sources/types';
import { checkJob, domainWithin, isValidApplyUrl, PUBLISHER_DOMAINS, type JobCheckResult } from './checks';
import { deobfuscateEmails, type DeobfuscationKind } from './deobfuscate';
import { DEFAULT_EG_HOLIDAYS, judgeFreshness, parseRelativeAge, publicationInterval, type Freshness, type PublicationInterval } from './dates';
import { normalizeCompany, normalizeKeyText } from './fingerprint';
import { createHash } from 'node:crypto';
import { MAX_POST_CHARS, type SanadJobFlag } from './parse';
import { reconcileWorkplace, resolvePlace, type PlaceResult } from './places';
import { decideRecipient, type RecipientDecision } from './recipient';
import { classifyRole, extractSeniority, SANAD_ROLES, titleSeniority, type SanadRoleId, type SanadSeniority, type SanadTrack } from './roles';
import { normalizeText } from '@/lib/funnel/arabic';
import { detectMoneyRequest, scanEmails } from './verify';
import { extractJobRequirements, extractSkills } from './requirements-extract';
import type { JobRequirements, SanadSkillId } from './vocab';

export interface NormalizedPosting {
  source: RawPosting['source'];
  sourceJobId: string;
  sourceUrl?: string | null;
  observedAtMs: number;
  /** Source-stated application deadline; null when the source gives none (S2#11). */
  validThroughMs: number | null;
  title: string;
  /** Public source text retained for the later parser and tailoring. */
  description: string;
  roleId: SanadRoleId | null;
  track: SanadTrack | null;
  seniority: SanadSeniority;
  place: PlaceResult;
  ageLabel: string | null;
  interval: PublicationInterval | null;
  employerName: string | null;
  /** normalizeCompany key — the name half of the canonical employer (B5). */
  employerNameKey: string | null;
  confidential: boolean;
  /** Host of the employer's website, unless it is a job board's page. */
  employerDomain: string | null;
  recipient: RecipientDecision;
  deobfuscated: DeobfuscationKind[];
  applyUrl: string | null;
  /** A poster-supplied apply option matches the email domain; this does not establish independent trust. */
  sameDomainJobPage: boolean;
  /** What the words right before the address say it is for (review P2). */
  applyContext: 'positive' | 'negative' | 'none';
  /** Seniority words in the title only — part of the vacancy identity (G10/P12). */
  titleSeniority: 'senior' | 'junior' | 'any';
  /** Hash of the normalised post text — identity for posts with no employer name or website (B3-R1). */
  textKey: string;
  publisher: string | null;
  flags: SanadJobFlag[];
  requirements: JobRequirements;
  skills: SanadSkillId[];
}

// Only explicit client wording makes a named intermediary's description employer evidence.
export const HIRING_CLIENT = /(?:^| )(?:hiring for|on behalf of|لصالح|لشركه)(?: |$)/u;

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return h.includes('.') ? h : null;
  } catch {
    return null;
  }
}

const isPublisherHost = (host: string) => PUBLISHER_DOMAINS.some((d) => domainWithin(host, d));

// What the address is for (reviews P2, B2-P2). Keywords in normalizeText form.
//  1. The CLAUSE the address sits in decides first: «Media enquiries: send requests to newsroom@x» is
//     negative even though "send" is nearer — a generic verb never overrides a negative label.
//     A clause with both a negative label and a strong CV word ("For inquiries and CVs: hr@x") is 'none'.
//  2. Otherwise the nearest keyword in the 160 characters before decides.
const STRONG_APPLY = ['cv', 'cvs', 'resume', 'resumes', 'apply', 'applications', 'application', 'السيره', 'سيرتك', 'سي في', 'التقديم', 'للتقديم', 'تقديم'];
const WEAK_APPLY = ['send', 'submit', 'email your', 'mail your', 'ابعت', 'ابعتو', 'ارسل', 'ارسال', 'يرسل', 'ترسل', 'يرجي'];
const APPLY_WORDS = [...STRONG_APPLY, ...WEAK_APPLY];
const NOT_APPLY_WORDS = ['press', 'media', 'enquiries', 'enquiry', 'inquiries', 'inquiry', 'questions', 'support', 'complaints', 'feedback',
  'partnership', 'partnerships', 'للاستفسار', 'استفسار', 'استفسارات', 'الاستفسارات', 'شكاوي', 'الدعم', 'الاعلام', 'للشكاوي'];

const padNorm = (s: string) => ` ${normalizeText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()} `;
const hasAny = (padded: string, words: readonly string[]) => words.some((w) => padded.includes(` ${w} `));

// A prohibition overrides even a strong CV keyword or an otherwise approvable inbox.
export function prohibitsEmail(text: string): boolean {
  const words = padNorm(text);
  // A bare «do not apply» / «لا تتقدم» usually qualifies the candidate («… if you lack 3 years»), not the channel.
  const english = / (?:do ?not|don ?t|do nt|never|no) (?:please )?(?:send|snd|sent|sendd|sned|e ?mails?|mail|submit|cvs?) | (?:do ?not|don ?t|do nt|never) apply (?:via|by|through|to|at|on) (?:e ?mail|this (?:e ?mail|address|mail)) /u;
  const arabic = / (?:ما? ?ت(?:بعت|بعث|رسل)و?ش|لا ?(?:ترسل|تبعت|تبعث|يرسل)(?:وا|ي)?|(?:ممنوع|عدم|يمنع) (?:ال)?(?:ارسال|بعث)) /u;
  const siteOnly = / (?:web ?site|webiste|wesbite|portal|online|careers page) only | only (?:via |through |on |at )?(?:our |the )?(?:web ?site|portal|online) | (?:ال)?موقع(?:نا)? (?:الالكتروني )?(?:فقط|بس|حصرا) /u;
  return english.test(words) || arabic.test(words) || siteOnly.test(words);
}

export function applyContextOf(text: string, email: string, title = ''): 'positive' | 'negative' | 'none' {
  if (prohibitsEmail(title + '\n' + text)) return 'negative';
  const at = text.toLowerCase().indexOf(email.toLowerCase());
  if (at < 0) return 'none';
  const windowRaw = text.slice(Math.max(0, at - 160), at);
  const clause = padNorm(windowRaw.split(/[.!?;؛\n\r•|]+/).pop() ?? '');
  const neg = hasAny(clause, NOT_APPLY_WORDS);
  if (neg) return hasAny(clause, STRONG_APPLY) ? 'none' : 'negative';
  if (hasAny(clause, APPLY_WORDS)) return 'positive';
  const before = padNorm(windowRaw);
  let best: { pos: number; kind: 'positive' | 'negative' } | null = null;
  for (const [words, kind] of [[APPLY_WORDS, 'positive'], [NOT_APPLY_WORDS, 'negative']] as const) {
    for (const w of words) {
      const pos = before.lastIndexOf(` ${w} `);
      if (pos >= 0 && (!best || pos > best.pos)) best = { pos, kind };
    }
  }
  return best?.kind ?? 'none';
}

export function normalizePosting(raw: RawPosting): NormalizedPosting {
  const flags: SanadJobFlag[] = [...(raw.flags ?? [])];
  if (raw.description.length > MAX_POST_CHARS && !flags.includes('truncated')) flags.push('truncated');
  const text = `${raw.title}\n${raw.description}`;
  if (detectMoneyRequest(text).found) flags.push('fee_request');

  // Owner-accepted board intake is site-apply only, even if a later actor emits an email in its text.
  const siteOnly = raw.source === 'wuzzuf' || raw.source === 'bayt';
  const contact = raw.contactEmail?.trim();
  const contactInText = contact && scanEmails(raw.description).emails.some(email => email.toLowerCase() === contact.toLowerCase());
  const recipientText = contact && !contactInText
    ? `${raw.description}\nContact email: ${contact}` : raw.description;
  const deob = deobfuscateEmails(siteOnly ? '' : recipientText);
  const recipient = decideRecipient(deob.text);
  flags.push(...recipient.flags);

  const employerSiteHost = hostOf(raw.employerWebsite);
  const employerDomain = employerSiteHost && !isPublisherHost(employerSiteHost) ? employerSiteHost : null;

  // Prefer the employer's own page, then the source's main link, then any valid option.
  const options = raw.applyOptions.filter((o) => isValidApplyUrl(o.url));
  const own = employerDomain ? options.find((o) => domainWithin(hostOf(o.url) ?? '', employerDomain)) : undefined;
  const applyUrl = own?.url ?? (isValidApplyUrl(raw.applyLink) ? raw.applyLink : options[0]?.url ?? null);

  const emailDomain = recipient.applyEmail ? recipient.applyEmail.slice(recipient.applyEmail.lastIndexOf('@') + 1).toLowerCase() : null;
  const sameDomainJobPage = Boolean(
    emailDomain && !isPublisherHost(emailDomain)
      && options.some((o) => { const h = hostOf(o.url); return h !== null && !isPublisherHost(h) && domainWithin(h, emailDomain); }),
  );

  const interval = raw.postedAtMs !== null
    ? { earliestMs: raw.postedAtMs, latestMs: raw.postedAtMs }
    : (() => { const age = parseRelativeAge(raw.ageLabel); return age ? publicationInterval(age, raw.observedAtMs) : null; })();

  const company = normalizeCompany(raw.employerName);
  const roleId = classifyRole(raw.title);
  return {
    source: raw.source,
    sourceJobId: raw.sourceJobId,
    sourceUrl: raw.sourceUrl ?? null,
    observedAtMs: raw.observedAtMs,
    validThroughMs: typeof raw.validThroughMs === 'number' && Number.isFinite(raw.validThroughMs) ? raw.validThroughMs : null,
    title: raw.title,
    description: raw.description.slice(0, MAX_POST_CHARS),
    roleId,
    track: roleId ? SANAD_ROLES[roleId].track : null,
    seniority: extractSeniority(`${raw.title}\n${raw.description}`),
    // S2#10: the posting's own workplace (title, «Work location:») is checked against the source's location.
    place: reconcileWorkplace(resolvePlace(raw.locationText), raw.title, raw.description),
    ageLabel: raw.ageLabel,
    interval,
    employerName: raw.employerName,
    employerNameKey: company.key,
    confidential: company.confidential,
    employerDomain,
    recipient,
    deobfuscated: deob.applied,
    applyUrl,
    sameDomainJobPage,
    applyContext: recipient.applyEmail ? applyContextOf(deob.text, recipient.applyEmail, raw.title) : 'none',
    titleSeniority: titleSeniority(raw.title),
    textKey: createHash('sha256').update(normalizeKeyText(raw.description)).digest('hex').slice(0, 16),
    publisher: raw.publisher,
    flags,
    requirements: extractJobRequirements(raw.title, raw.description),
    skills: extractSkills(text),
  };
}

export interface JudgedPosting {
  posting: NormalizedPosting;
  freshness: Freshness;
  check: JobCheckResult;
}

/** B6 on a normalised posting. Re-run at send time with the canonical employer's domains (B5). */
export type MxVerdict = 'ok' | 'fail' | 'unknown';

/** checkMx reason → B6 verdict. Timeouts and errors are 'unknown' (never auto), not 'fail'. */
export function mxVerdict(reason: string | null | undefined): MxVerdict {
  if (reason === 'ok') return 'ok';
  if (reason === 'no_mx' || reason === 'null_mx' || reason === 'nxdomain') return 'fail';
  return 'unknown';
}

export function judgePosting(
  posting: NormalizedPosting,
  opts: {
    nowMs: number;
    employerDomains?: readonly string[];
    /** Independent curated trust for the recipient's employer domain, never inferred from posting metadata. */
    curatedKnown?: boolean;
    holidays?: ReadonlySet<string>;
    /** MX verdict per apply domain; missing = 'unknown'. */
    mx?: Readonly<Record<string, MxVerdict>>;
  },
): JudgedPosting {
  const freshness = judgeFreshness(posting.interval?.earliestMs ?? null, opts.nowMs, opts.holidays ?? new Set(DEFAULT_EG_HOLIDAYS));
  const email = posting.recipient.applyEmail;
  const emailDomain = email ? email.slice(email.lastIndexOf('@') + 1).toLowerCase() : null;
  const check = checkJob({
    flags: posting.flags,
    applyEmail: email,
    applyUrl: posting.applyUrl,
    confidential: posting.confidential,
    employerDomains: opts.employerDomains ?? (posting.employerDomain ? [posting.employerDomain] : []),
    corroboration: { sameDomainJobPage: posting.sameDomainJobPage, curatedKnown: opts.curatedKnown ?? false },
    fresh: freshness.fresh,
    mx: (emailDomain && opts.mx?.[emailDomain]) || 'unknown',
    deobfuscated: Boolean(email) && posting.deobfuscated.length > 0,
    applyContext: posting.applyContext,
  });
  return { posting, freshness, check };
}
