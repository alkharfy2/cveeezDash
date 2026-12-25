import type { Firestore } from 'firebase-admin/firestore';
import type { BudgetCaps, BudgetPool } from '../budget/ledger';
import { isValidApplyUrl, hasCorrelatedSafetyConflict, needsSafetyEvidence, type RouteSafetyEvidence } from '../jobs/checks';
import { collectSeed } from '../jobs/collect';
import { hasForeignWorkplace } from '../jobs/places';
import { displayJobTitle, SANAD_SEARCH_CITY_IDS } from '../jobs/roles';
import { titleAsksEnglish } from '../jobs/specializations';
import { COL } from '../jobs/store';
import { jobTextHash, SANAD_JOB_BRIEFS_COLLECTION } from '../cv/job-brief';
import { loadRecentMatchJobs } from '../match/pool';
import { loadMatchPolicy } from '../match/policy';
import { readSanadHolidays } from '../alloc/config';
import { matchJob, rankJobsForProfile } from '../match/rank';
import { matchJobFromVacancy } from '../match/job';
import { postGender, samePost, uniquePosts } from '../match/post-identity';
import { evaluateRequirements, isJuniorTitle } from '../match/requirements';
import { matchReasonsAr, placeLabelAr, ROLE_LABEL_AR } from '../match/reasons';
import type { Governorate } from '../jobs/places';
import type { MatchResult, SanadMatchJob, SanadMatchProfile } from '../match/types';
import { sanadLog } from '../redact';
import { containsContact, previewDisplayText, PREVIEW_DISPLAY_LIMITS as displayLimits } from './scrub';
import { FUNNEL_LIMITS, type Avoid, type JobSearch, type JobSuggestion, type PreviewItem, type PreviewResult } from './types';
import { avoidsJob, isRemoteTitle, nearbyJobs } from './job-search';
import { licenceFits, readJobAd, type JobAd } from './ad-details';
import type { JobGuide } from './guided-state';
import { jobVisible } from '../jobs/visibility';

export interface PreviewDeps {
  db: Firestore;
  nowMs: number;
  pool: BudgetPool;
  /** Read stored identity before permitting simulator-only public supply. */
  convId?: string;
  /** They asked for work from home only: posts titled so come first. */
  remoteOnly?: boolean;
  /** Work they turned down. */
  avoid?: Avoid;
  /** JSearch top-up for missing (role, city) pairs; omitted → cache only. */
  search?: { apiKeys: string[]; baseUrl?: string; fetchImpl?: typeof fetch; caps?: BudgetCaps; deadlineMs?: number };
}

const ELIGIBLE = ['email_auto', 'email_needs_approval', 'kit'];

export interface PreviewContactEvidence { url: string | null; email: string | null }
/** The one revealed contact in a free preview may only come from an EXACT match (audit B4):
 * a "near" top-up job must never carry the single exposed contact. Returns the index into
 * `evidence` of the revealed contact (site URL preferred over email), or -1 when no exact
 * match has any contact to reveal. */
export function pickPreviewContactIndex(evidence: readonly (PreviewContactEvidence | null)[], exactCount: number): number {
  const exact = evidence.slice(0, Math.max(0, exactCount));
  const siteIndex = exact.findIndex((e) => e?.url != null);
  return siteIndex >= 0 ? siteIndex : exact.findIndex((e) => e?.email != null);
}

async function allowSynthetic(db: Firestore, convId?: string): Promise<boolean> {
  const conversation = convId ? (await db.doc(`sanad_conversations/${convId}`).get()).data() : null;
  return conversation?.transport === 'sim' && conversation.state?.synthetic === true;
}

function listing(job: SanadMatchJob, employer: string | null, own?: Governorate | null, genderKnown = true): JobSuggestion {
  const onlyFor = genderKnown ? null : postGender(job);
  const roleLabel = job.roleId === null ? 'وظيفة' : ROLE_LABEL_AR[job.roleId];
  return {
    vacancyId: job.vacancyId,
    titleAr: previewDisplayText(displayJobTitle(job.title), displayLimits.title) || roleLabel,
    ...(job.roleId === null ? {} : { roleAr: roleLabel }),
    employerAr: job.employer.confidential || employer === null ? null : previewDisplayText(employer, displayLimits.employer) || null,
    placeAr: placeLabelAr(job.place, own),
    ...(onlyFor ? { onlyFor } : {}),
  };
}

/** The suggestions a customer already received, as facts for an answer about them (no contacts). */
export async function shownJobs(db: Firestore, convId: string, vacancyIds: string[]): Promise<string[]> {
  const includeSynthetic = await allowSynthetic(db, convId);
  const lines = await Promise.all(vacancyIds.slice(0, FUNNEL_LIMITS.previewItems).map(async id => {
    const vacancy = (await db.doc(`${COL.vacancies}/${id}`).get()).data();
    const proof = vacancy ? await previewEvidence(db, id, includeSynthetic) : null;
    if (!vacancy || !proof) return null;
    const item = listing(matchJobFromVacancy(id, vacancy), proof.employer);
    const line = [item.titleAr, item.roleAr && `in Arabic: ${item.roleAr}`, item.employerAr, item.placeAr].filter(Boolean).join(' — ');
    if (containsContact(line)) return null;
    // «المرتب كام؟», «كام ساعة؟»: the post itself has the answer when anybody has it.
    const details = postDetails(proof.text);
    return details ? `${line} — the post says: ${details}` : line;
  }));
  return lines.filter(line => line !== null);
}

/** The post's own words for an answer about the job, with no way to apply in them. */
export function postDetails(text: string | null): string | null {
  const said = text && previewDisplayText(text.replace(/\s+/gu, ' '), FUNNEL_LIMITS.postDetailChars);
  return said && !containsContact(said) ? said : null;
}

/** Fields whose roles are close enough to stand in for each other. An engineer's or a developer's are not, and HR is not office work. */
const KINDRED_ROLES: ReadonlySet<string> = new Set(['accounting', 'sales', 'customer_service', 'supply_chain', 'security', 'services']);

/** The funnel reads the same pool many times an hour; three minutes of age change nothing (each job shown is checked again from the database). */
const POOL_TTL_MS = 180_000;
const pools = new Map<boolean, { db: Firestore; atMs: number; pool: ReturnType<typeof loadRecentMatchJobs> }>();
function funnelPool(db: Firestore, nowMs: number, includeSynthetic: boolean): ReturnType<typeof loadRecentMatchJobs> {
  if (process.env.FIRESTORE_EMULATOR_HOST) return loadRecentMatchJobs(db, nowMs, { includeSynthetic });
  const kept = pools.get(includeSynthetic);
  if (kept?.db === db && nowMs >= kept.atMs && nowMs - kept.atMs < POOL_TTL_MS) return kept.pool;
  const pool = loadRecentMatchJobs(db, nowMs, { includeSynthetic });
  pools.set(includeSynthetic, { db, atMs: nowMs, pool });
  pool.catch(() => pools.delete(includeSynthetic));
  return pool;
}

/** What the ad itself says against this customer. Something the ad does not say is no reason to hide it. */
function adSuits(ad: JobAd, guide: JobGuide): boolean {
  if (guide.age != null && (ad.ageMin !== undefined && guide.age < ad.ageMin || ad.ageMax !== undefined && guide.age > ad.ageMax)) return false;
  return !(guide.licence && !licenceFits(guide.licence, ad)) && !(guide.minSalary && ad.salaryMax !== undefined && ad.salaryMax < guide.minSalary);
}

/** A local directory lookup, separate from the one-per-number CV preview and its contact. `guide`: the ad behind each job comes with it (#171). */
export async function suggestJobs(db: Firestore, convId: string, nowMs: number, query: JobSearch, who?: SanadMatchProfile | null, guide?: JobGuide): Promise<JobSuggestion[]> {
  const includeSynthetic = await allowSynthetic(db, convId);
  const [{ jobs }, holidays, policy] = await Promise.all([funnelPool(db, nowMs, includeSynthetic), readSanadHolidays(db), who ? loadMatchPolicy(db) : null]);
  // After the card a search knows the person: what the free matches leave out (a junior post for 15 years of work, the other gender,
  // residents of another city) must not come back when they ask again.
  const checked = new Map<string, boolean>(); // up to three searches read the same pool
  const suits = (job: SanadMatchJob): boolean => {
    if (!who || !policy) return true;
    const known = checked.get(job.vacancyId);
    if (known !== undefined) return known;
    const fits = !evaluateRequirements(who, job, { nowMs, policy, holidays }).checks
      .some(check => check.status === 'fail' && ['seniority', 'gender', 'residency'].includes(check.id));
    checked.set(job.vacancyId, fits); return fits;
  };
  const languages = [...new Set([...query.languages ?? [], ...(who?.skills ?? []).filter(skill => skill.startsWith('lang_'))])];
  if (languages.length) query = { ...query, languages };
  if (who?.gender) query = { ...query, gender: who.gender };
  const years = who?.years ?? guide?.years ?? null;
  const junior = (job: SanadMatchJob) => Number((years ?? 0) >= 5 && isJuniorTitle(job.title, job.requirements?.minYears));
  // Two years short of what the ad asks for is a no from the company; one year is worth trying, after the others.
  const short = (job: SanadMatchJob) => guide && years !== null ? Math.max(0, (job.requirements?.minYears ?? 0) - years) : 0;
  const open = (job: SanadMatchJob) => !guide || job.track !== null && !guide.exclude?.includes(job.vacancyId) && short(job) < 2;
  const search = async (wanted: JobSearch, anywhere = false): Promise<JobSuggestion[]> => {
    // A few spares: a job hidden by its safety evidence must not shorten the list or empty it.
    const batch = FUNNEL_LIMITS.previewItems * 2;
    const top = nearbyJobs(wanted, jobs, nowMs, holidays, anywhere).filter(job => suits(job) && open(job)).sort((a, b) => junior(a) - junior(b) || short(a) - short(b)).slice(0, guide ? batch * 4 : batch);
    const read = async (job: SanadMatchJob): Promise<JobSuggestion | null> => {
      const proof = await previewEvidence(db, job.vacancyId, includeSynthetic);
      if (!proof) return null;
      const item = listing(job, proof.employer, wanted.place.governorate, !!wanted.gender);
      if (containsContact(JSON.stringify(item))) return null;
      if (!guide) return item;
      const ad = readJobAd(proof.text, job.validThroughMs);
      return adSuits(ad, guide) ? { ...item, found: { vacancyId: job.vacancyId, track: job.track!, roleId: job.roleId, ad } } : null;
    };
    const results: JobSuggestion[] = [];
    for (let i = 0; i < top.length && results.length < FUNNEL_LIMITS.previewItems; i += batch) {
      results.push(...(await Promise.all(top.slice(i, i + batch).map(read))).filter(item => item !== null));
    }
    return results.slice(0, FUNNEL_LIMITS.previewItems);
  };
  const near = await search(query);
  // «مدير مبيعات» in Cairo found nothing while sales posts were open: the rest of the same field comes before «ملقيتش».
  const local = near.length || query.remoteOnly || !query.field.roleId || !KINDRED_ROLES.has(query.field.track) ? near
    : await search({ ...query, field: { track: query.field.track, roleId: null } });
  if (local.length || query.remoteOnly) return local;
  // Campaign 2026-12-22: outside Greater Cairo most fields have no vacancy at all. Offer the same field there, and say so.
  const cairo = query.place.metro === 'greater_cairo' ? [] : await search({ ...query, place: { governorate: null, metro: 'greater_cairo' } });
  if (cairo.length || query.any) return cairo.map(item => ({ ...item, elsewhere: true }));
  // #165: the garment and weaving factories are in other towns: people in Cairo were told «ملقيتش» while Sharqia had three.
  return (await search(query, true)).map(item => ({ ...item, elsewhere: true, farther: true }));
}

/** The way to apply for one job the customer chose and paid for, checked again now: an ad that closed since has none. */
export async function jobRoute(db: Firestore, convId: string, vacancyId: string): Promise<{ url: string | null; email: string | null } | null> {
  const proof = await previewEvidence(db, vacancyId, await allowSynthetic(db, convId));
  return proof && (proof.url || proof.email) ? { url: proof.url, email: proof.email } : null;
}

/** Free proof of matching: shared cache, optional budgeted top-up, at most one checked contact. */
export async function buildFreePreview(deps: PreviewDeps, profile: SanadMatchProfile): Promise<PreviewResult> {
  const { db, nowMs } = deps;
  const includeSynthetic = await allowSynthetic(db, deps.convId);
  const policy = await loadMatchPolicy(db);
  // B10: freshness in the preview must use the owner's configured holidays (sanad_config/holidays),
  // like every other path — not the built-in list that matchJob falls back to when none are passed.
  const holidays = await readSanadHolidays(db);
  let jobs: SanadMatchJob[] = [];
  const rank = async (load = funnelPool(db, nowMs, includeSynthetic)) => {
    jobs = (await load).jobs.filter(job => !avoidsJob(deps.avoid, job));
    return rankJobsForProfile(profile, jobs, { nowMs, policy, holidays, mode: 'preview' });
  };
  let ranked = await rank();
  let searchedPairs = 0;
  const searchRoles = profile.roleIds;
  let cacheOnly = !deps.search || searchRoles.length === 0;
  const cityId = SANAD_SEARCH_CITY_IDS.find((id) => id === profile.city.metro);
  if (ranked.length < 3 && deps.search && cityId && searchRoles.length > 0) {
    try {
      const summary = await collectSeed({
        db, nowMs, apiKeys: deps.search.apiKeys, baseUrl: deps.search.baseUrl, fetchImpl: deps.search.fetchImpl,
        caps: deps.search.caps, deadlineMs: deps.search.deadlineMs, pool: deps.pool,
        seed: searchRoles.map((roleId) => ({ roleId, cityId })), window: 'today', owner: `preview-${nowMs}`,
      });
      searchedPairs = summary.fetched;
      cacheOnly = ['budget', 'provider_quota', 'provider_quota_unknown', 'quota_or_auth'].some((s) => s === summary.stoppedBy);
      if (summary.fetched > 0) ranked = await rank(loadRecentMatchJobs(db, nowMs, { includeSynthetic }));
    } catch {
      cacheOnly = true;
      sanadLog.warn('preview', 'Preview search failed; using cached matches');
    }
  }

  const checkOf = (r: MatchResult, id: string) => r.requirements.checks.find((c) => c.id === id);
  // Campaign 2026-12-22: 20 of 40 customers with no English saw English-speaking posts right before the offer.
  const speaksEnglish = profile.skills.includes('lang_english');
  const asksEnglish = (r: MatchResult) => Number(!speaksEnglish && titleAsksEnglish(r.job.title));
  // Campaign 2026-12-23: the only two exact posts asked for English, and the customer left. Without English, near posts come before
  // those, except one for another language or stack they lack («German speaker»): that is the last resort.
  const barrier = (r: MatchResult) => speaksEnglish ? 0 : checkOf(r, 'specialization')?.status === 'fail' ? 2 : asksEnglish(r);
  // From five years on a junior post comes last; from eight the matcher drops it.
  const junior = (r: MatchResult) => Number((profile.years ?? 0) >= 5 && isJuniorTitle(r.job.title, r.job.requirements?.minYears));
  const onSite = (r: MatchResult) => Number(!!deps.remoteOnly && !isRemoteTitle(r.job.title));
  // «عاملة نظافة» or «ذكور فقط» after the posts open to both, while the card does not say who is reading.
  const restricted = (r: MatchResult) => Number(profile.gender === null && !!postGender(r.job));
  // One post kept under several ids must not fill the three places (campaign 2026-12-25: the same ad three times, then the price).
  const exact = uniquePosts([...ranked].sort((a, b) => onSite(a) - onSite(b) || asksEnglish(a) - asksEnglish(b) || restricted(a) - restricted(b) || junior(a) - junior(b)), r => r.job);
  // #76: top up with nearby open jobs in Egypt. Engineering roles span distinct disciplines, so even
  // a near match must be one of the engineer's roles.
  const taken = new Set(ranked.map((r) => r.vacancyId));
  // A few spares: a job hidden by its safety evidence must not shorten the list.
  const wanted = FUNNEL_LIMITS.previewItems * 2;
  const near = exact.filter((r) => !barrier(r) && !onSite(r)).length >= wanted ? [] : uniquePosts(jobs.filter((job) => !taken.has(job.vacancyId) && job.track === profile.track)
    .map((job) => matchJob(profile, job, { nowMs, policy, holidays }))
    .filter((r) => checkOf(r, 'job_open')?.status === 'pass'
      && (profile.track !== 'engineering' || checkOf(r, 'role')?.status === 'pass')
      && !['location_abroad', 'location_conflict'].includes(checkOf(r, 'location')?.code ?? '')
      // Campaign 2026-12-21: never top up with a sentence-as-title or an internship for an experienced customer.
      && checkOf(r, 'title')?.status !== 'fail' && checkOf(r, 'seniority')?.status !== 'fail'
      // «Male Applicants Only», «Alexandria Residents Only»: a post that turns them away is no suggestion.
      && checkOf(r, 'gender')?.status !== 'fail' && checkOf(r, 'residency')?.status !== 'fail')
    .sort((a, b) => onSite(a) - onSite(b) || Number(checkOf(b, 'role')?.status === 'pass') - Number(checkOf(a, 'role')?.status === 'pass')
      || asksEnglish(a) - asksEnglish(b) || restricted(a) - restricted(b) || junior(a) - junior(b)
      || a.requirements.checks.filter((c) => c.status === 'fail').length - b.requirements.checks.filter((c) => c.status === 'fail').length
      || Number(b.freshness.fresh) - Number(a.freshness.fresh)
      || (b.score?.score ?? 0) - (a.score?.score ?? 0)
      || (a.tieBreak < b.tieBreak ? -1 : a.tieBreak > b.tieBreak ? 1 : 0)), r => r.job)
    .filter(r => !exact.some(other => samePost(other.job, r.job)));
  // Asked for work from home only: a remote post in English still comes before an on-site one, and the list never says there is none.
  const lacks = (r: MatchResult) => Number(barrier(r) === 2);
  const top = [...exact, ...near].sort((a, b) => lacks(a) - lacks(b) || onSite(a) - onSite(b) || barrier(a) - barrier(b)).slice(0, wanted);
  const evidence = await Promise.all(top.map(result => previewEvidence(db, result.vacancyId, includeSynthetic)));
  const shown = top.flatMap((result, index) => {
    const proof = evidence[index];
    return proof ? [{ result, proof, isNear: !taken.has(result.vacancyId) }] : [];
  }).slice(0, FUNNEL_LIMITS.previewItems);
  // Exact and near posts can alternate: a near one offers no contact here, whatever its place in the list.
  const contactIndex = pickPreviewContactIndex(shown.map(({ proof, isNear }) => isNear ? null : proof), shown.length);
  const items = shown.map(({ result, proof, isNear }, index): PreviewItem => {
    const { job } = result;
    const roleLabel = job.roleId === null ? 'وظيفة' : ROLE_LABEL_AR[job.roleId];
    const item: PreviewItem = {
      rank: index + 1, vacancyId: result.vacancyId,
      ...listing(job, proof.employer, profile.city.governorate, profile.gender !== null),
      ...(isRemoteTitle(job.title) ? { remote: true as const } : {}),
      fresh: result.freshness.fresh, channel: job.eligibleEmail ? 'email' : 'kit',
      ...(asksEnglish(result) ? { asksEnglish: true as const } : {}),
      ...(isNear ? { near: true as const, ...(checkOf(result, 'location')?.code === 'other_area' ? { elsewhere: true } : {}) } : {}),
      reasonsAr: matchReasonsAr(result, profile, 3).map(text => previewDisplayText(text, displayLimits.reason)).filter(Boolean),
      contact: index !== contactIndex ? null : proof.url != null
        ? { kind: 'url', value: proof.url } : { kind: 'email', value: proof.email! },
    };
    // Display fields only: the vacancy id is a hex hash, and 7 digits in a row would read as a phone number.
    if (containsContact(JSON.stringify([item.titleAr, item.employerAr, item.placeAr, item.reasonsAr]))) {
      item.titleAr = roleLabel;
      item.employerAr = null;
      item.reasonsAr = [];
      sanadLog.warn('preview', 'Contact detected in preview display fields', { vacancyId: item.vacancyId });
    }
    return item;
  });
  // A post in another governorate, in another role, or for a language or stack they lack is no reason to sell them a search. Work from home has no place.
  const suited = shown.filter(({ result, isNear }) => checkOf(result, 'specialization')?.status !== 'fail' && (!isNear
    || checkOf(result, 'role')?.status === 'pass' && (isRemoteTitle(result.job.title) || checkOf(result, 'location')?.code !== 'other_area'))).length;
  return { status: items.length ? 'shown' : 'none', items, searchedPairs, cacheOnly, suited, reviewed: jobs.filter(job => job.track === profile.track).length };
}

async function previewEvidence(db: Firestore, vacancyId: string, includeSynthetic: boolean) {
  const vacancy = (await db.doc(`${COL.vacancies}/${vacancyId}`).get()).data();
  if (!jobVisible(vacancy, includeSynthetic)) return null;
  const members = (vacancy?.members ?? {}) as Record<string, RouteSafetyEvidence & { disposition?: unknown }>;
  const legacyDrops = Object.keys(members).filter(id => needsSafetyEvidence(members[id]));
  if (legacyDrops.length > 10) return null;
  const ids = [...Object.keys(members).filter(id => ELIGIBLE.includes(String(members[id]?.disposition))).sort().slice(0, 10), ...legacyDrops];
  const postings = ids.length ? await db.getAll(...ids.map((id) => db.doc(`${COL.postings}/${id}`))) : [];
  // Review round 2, S2#13: a preparation that parsed the CURRENT text and found a fee/scam is safety evidence for
  // the same route, so another customer's free preview never shows that link.
  const briefs = ids.length ? await db.getAll(...ids.map((id) => db.doc(`${SANAD_JOB_BRIEFS_COLLECTION}/${id}`))) : [];
  const briefEvidence = briefs.flatMap((b, i): RouteSafetyEvidence[] => {
    const brief = b.data(), p = postings[i]?.data();
    if (!brief || !p || typeof p.description !== 'string' || brief.textHash !== jobTextHash(p.description)) return [];
    const flags = Array.isArray(brief.flags) ? brief.flags.filter((f: unknown) => f === 'fee_request' || f === 'scam_signals') : [];
    return flags.length ? [{ flags, applyEmail: typeof p.applyEmail === 'string' ? p.applyEmail : null, applyUrl: typeof p.applyUrl === 'string' ? p.applyUrl : null }] : [];
  });
  let employer: string | null = null;
  let url: string | null = null;
  let email: string | null = null;
  let text: string | null = null;
  const safety = [...Object.values(members), ...postings.flatMap(s => s.exists ? [s.data()!] : []), ...briefEvidence];
  let safe = false;
  let conflicted = false;
  for (const snapshot of postings) {
    const p = snapshot.data();
    if (!p || !jobVisible(p, includeSynthetic) || !ELIGIBLE.includes(p.disposition)) continue;
    // A named employer's vacancy may omit the full posting description.
    if (hasForeignWorkplace(p.title, p.description)) return null;
    if (hasCorrelatedSafetyConflict(p, safety)) { conflicted = true; continue; }
    safe = true;
    // A confidential employer may be named in its own text.
    // An ad that names nobody hides nothing: its text answers «المرتب كام؟» like any other.
    if (text === null && (p.confidential !== true || !p.employerName) && typeof p.description === 'string' && p.description.trim()) text = p.description;
    if (employer === null && p.confidential !== true && typeof p.employerName === 'string' && p.employerName.trim()) {
      employer = p.employerName;
    }
    if (url === null && p.channel === 'site' && typeof p.applyUrl === 'string' && isValidApplyUrl(p.applyUrl)) url = p.applyUrl;
    if (email === null && p.channel === 'email' && ['email_auto', 'email_needs_approval'].includes(p.disposition)
      && typeof p.applyEmail === 'string' && p.applyEmail.trim()) email = p.applyEmail;
  }
  // Missing proof withholds contact and employer; only correlated conflicts hide the vacancy.
  return conflicted && !safe ? null : { employer, url, email, text };
}
