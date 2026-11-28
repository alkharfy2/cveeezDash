import type { Firestore } from 'firebase-admin/firestore';
import type { BudgetCaps, BudgetPool } from '../budget/ledger';
import { isValidApplyUrl } from '../jobs/checks';
import { collectSeed } from '../jobs/collect';
import { SANAD_SEARCH_CITY_IDS } from '../jobs/roles';
import { COL } from '../jobs/store';
import { loadRecentMatchJobs } from '../match/pool';
import { loadMatchPolicy } from '../match/policy';
import { rankJobsForProfile } from '../match/rank';
import { GOVERNORATE_LABEL_AR, matchReasonsAr, METRO_LABEL_AR, ROLE_LABEL_AR } from '../match/reasons';
import type { SanadMatchProfile } from '../match/types';
import { sanadLog } from '../redact';
import { containsContact, scrubContacts } from './scrub';
import type { PreviewItem, PreviewResult } from './types';
import { jobVisible } from '../jobs/visibility';

export interface PreviewDeps {
  db: Firestore;
  nowMs: number;
  pool: BudgetPool;
  /** Read stored identity before permitting simulator-only public supply. */
  convId?: string;
  /** JSearch top-up for missing (role, city) pairs; omitted → cache only. */
  search?: { apiKey: string; baseUrl?: string; fetchImpl?: typeof fetch; caps?: BudgetCaps; deadlineMs?: number };
}

const ELIGIBLE = ['email_auto', 'email_needs_approval', 'kit'];

/** Free proof of matching: shared cache, optional budgeted top-up, at most one checked contact. */
export async function buildFreePreview(deps: PreviewDeps, profile: SanadMatchProfile): Promise<PreviewResult> {
  const { db, nowMs } = deps;
  const conversation = deps.convId ? (await db.doc(`sanad_conversations/${deps.convId}`).get()).data() : null;
  const includeSynthetic = conversation?.transport === 'sim' && conversation.state?.synthetic === true;
  const policy = await loadMatchPolicy(db);
  const rank = async () => rankJobsForProfile(profile, (await loadRecentMatchJobs(db, nowMs, { includeSynthetic })).jobs,
    { nowMs, policy, mode: 'preview' });
  let ranked = await rank();
  let searchedPairs = 0;
  let cacheOnly = !deps.search;
  const cityId = SANAD_SEARCH_CITY_IDS.find((id) => id === profile.city.metro);
  if (ranked.length < 3 && deps.search && cityId) {
    try {
      const summary = await collectSeed({
        db, nowMs, apiKey: deps.search.apiKey, baseUrl: deps.search.baseUrl, fetchImpl: deps.search.fetchImpl,
        caps: deps.search.caps, deadlineMs: deps.search.deadlineMs, pool: deps.pool,
        seed: profile.roleIds.map((roleId) => ({ roleId, cityId })), window: 'today', owner: `preview-${nowMs}`,
      });
      searchedPairs = summary.fetched;
      cacheOnly = ['budget', 'provider_quota', 'provider_quota_unknown', 'quota_or_auth'].some((s) => s === summary.stoppedBy);
      if (summary.fetched > 0) ranked = await rank();
    } catch {
      cacheOnly = true;
      sanadLog.warn('preview', 'Preview search failed; using cached matches');
    }
  }

  const top = ranked.slice(0, 3);
  const evidence = await Promise.all(top.map(async (result) => {
    const vacancy = (await db.doc(`${COL.vacancies}/${result.vacancyId}`).get()).data();
    if (!jobVisible(vacancy, includeSynthetic)) return null;
    const members = (vacancy?.members ?? {}) as Record<string, { disposition?: unknown }>;
    const ids = Object.keys(members).filter((id) => ELIGIBLE.includes(String(members[id]?.disposition)))
      .sort().slice(0, 10);
    const postings = ids.length ? await db.getAll(...ids.map((id) => db.doc(`${COL.postings}/${id}`))) : [];
    let employer: string | null = null;
    let url: string | null = null;
    let email: string | null = null;
    for (const snapshot of postings) {
      const p = snapshot.data();
      if (!p || !jobVisible(p, includeSynthetic)) continue;
      if (employer === null && p.confidential !== true && typeof p.employerName === 'string' && p.employerName.trim()) {
        employer = p.employerName;
      }
      if (url === null && p.channel === 'site' && typeof p.applyUrl === 'string' && isValidApplyUrl(p.applyUrl)) url = p.applyUrl;
      if (email === null && p.channel === 'email' && ['email_auto', 'email_needs_approval'].includes(p.disposition)
        && typeof p.applyEmail === 'string' && p.applyEmail.trim()) email = p.applyEmail;
    }
    return { employer, url, email };
  }));
  const siteIndex = evidence.findIndex((e) => e?.url != null);
  const contactIndex = siteIndex >= 0 ? siteIndex : evidence.findIndex((e) => e?.email != null);
  const items = top.flatMap((result, index): PreviewItem[] => {
    const { job } = result;
    const roleLabel = job.roleId === null ? 'وظيفة' : ROLE_LABEL_AR[job.roleId];
    const proof = evidence[index];
    if (!proof) return [];
    const item: PreviewItem = {
      rank: index + 1, vacancyId: result.vacancyId,
      titleAr: scrubContacts(job.title) || roleLabel,
      employerAr: job.employer.confidential || proof.employer === null ? null : scrubContacts(proof.employer) || null,
      placeAr: (job.place.governorate === null ? null : GOVERNORATE_LABEL_AR[job.place.governorate])
        ?? (job.place.metro === null ? null : METRO_LABEL_AR[job.place.metro]),
      fresh: result.freshness.fresh, channel: job.eligibleEmail ? 'email' : 'kit',
      reasonsAr: matchReasonsAr(result, profile, 3).map(scrubContacts).filter(Boolean),
      contact: index !== contactIndex ? null : siteIndex >= 0
        ? { kind: 'url', value: proof.url! } : { kind: 'email', value: proof.email! },
    };
    // Display fields only: the vacancy id is a hex hash, and 7 digits in a row would read as a phone number.
    if (containsContact(JSON.stringify([item.titleAr, item.employerAr, item.placeAr, item.reasonsAr]))) {
      item.titleAr = roleLabel;
      item.employerAr = null;
      item.reasonsAr = [];
      sanadLog.warn('preview', 'Contact detected in preview display fields', { vacancyId: item.vacancyId });
    }
    return [item];
  });
  return { status: items.length ? 'shown' : 'none', items, searchedPairs, cacheOnly };
}
