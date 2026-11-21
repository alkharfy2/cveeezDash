/**
 * B4 + B6 for one posting, code only (no LLM): RawPosting → what Sanad knows about it, and what the
 * checks allow. The LLM parse (B0) is added only for jobs about to be shown or applied to.
 */
import type { RawPosting } from '../sources/types';
import { checkJob, domainWithin, isValidApplyUrl, PUBLISHER_DOMAINS, type JobCheckResult } from './checks';
import { deobfuscateEmails, type DeobfuscationKind } from './deobfuscate';
import { DEFAULT_EG_HOLIDAYS, judgeFreshness, parseRelativeAge, publicationInterval, type Freshness, type PublicationInterval } from './dates';
import { normalizeCompany } from './fingerprint';
import type { SanadJobFlag } from './parse';
import { resolvePlace, type PlaceResult } from './places';
import { decideRecipient, type RecipientDecision } from './recipient';
import { classifyRole, extractSeniority, SANAD_ROLES, type SanadRoleId, type SanadSeniority, type SanadTrack } from './roles';
import { detectMoneyRequest } from './verify';

export interface NormalizedPosting {
  source: RawPosting['source'];
  sourceJobId: string;
  observedAtMs: number;
  title: string;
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
  /** A job page on the apply email's own domain lists this job (B6 corroboration, review W2). */
  sameDomainJobPage: boolean;
  publisher: string | null;
  flags: SanadJobFlag[];
}

function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    return h.includes('.') ? h : null;
  } catch {
    return null;
  }
}

const isPublisherHost = (host: string) => PUBLISHER_DOMAINS.some((d) => domainWithin(host, d));

export function normalizePosting(raw: RawPosting): NormalizedPosting {
  const flags: SanadJobFlag[] = [];
  const text = `${raw.title}\n${raw.description}`;
  if (detectMoneyRequest(text).found) flags.push('fee_request');

  const deob = deobfuscateEmails(raw.description);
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
    observedAtMs: raw.observedAtMs,
    title: raw.title,
    roleId,
    track: roleId ? SANAD_ROLES[roleId].track : null,
    seniority: extractSeniority(`${raw.title}\n${raw.description}`),
    place: resolvePlace(raw.locationText),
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
    publisher: raw.publisher,
    flags,
  };
}

export interface JudgedPosting {
  posting: NormalizedPosting;
  freshness: Freshness;
  check: JobCheckResult;
}

/** B6 on a normalised posting. Re-run at send time with the canonical employer's domains (B5). */
export function judgePosting(
  posting: NormalizedPosting,
  opts: { nowMs: number; employerDomains?: readonly string[]; curatedKnown?: boolean; holidays?: ReadonlySet<string> },
): JudgedPosting {
  const freshness = judgeFreshness(posting.interval?.earliestMs ?? null, opts.nowMs, opts.holidays ?? new Set(DEFAULT_EG_HOLIDAYS));
  const check = checkJob({
    flags: posting.flags,
    applyEmail: posting.recipient.applyEmail,
    applyUrl: posting.applyUrl,
    confidential: posting.confidential,
    employerDomains: opts.employerDomains ?? (posting.employerDomain ? [posting.employerDomain] : []),
    corroboration: { sameDomainJobPage: posting.sameDomainJobPage, curatedKnown: opts.curatedKnown ?? false },
    fresh: freshness.fresh,
  });
  return { posting, freshness, check };
}
