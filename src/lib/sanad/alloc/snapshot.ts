import { erasureActive } from '../funnel/erasure';
import type { DocumentReference, DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import type { FunnelState } from '../funnel/types';
import { toMatchProfile } from '../funnel/profile';
import { judgeFreshness } from '../jobs/dates';
import { hasForeignWorkplace } from '../jobs/places';
import { loadRecentMatchJobs } from '../match/pool';
import { rankProfilesForJob } from '../match/rank';
import { matchJobFromVacancy } from '../match/job';
import type { MatchPolicy } from '../match/policy';
import type { Subscription } from '../plans/types';
import { digestYmdFor, type AllocConfig } from './config';
import type { AllocationJob, AllocationPlanInput, AllocationProfile, EmployerRole } from './batch';
import { finallyReleased, inReapplyWindow, pruneEmployer } from './decisions';
import { allocationIdFor, appliedKey, customerDayKey, scopedKey } from './keys';
import { readEmployer } from './ledger';
import { ALLOC_COL, type Allocation, type VacancyLedger } from './types';
import { customerKillRef } from '../safety/kill';
import { jobVisible } from '../jobs/visibility';
import { customerGmailConnected, OAUTH } from '../gmail/oauth';
import { SANAD_TRACK_IDS, type SanadTrack } from '../tracks';

interface Member { disposition: string; channel: string | null }
interface Posting extends Member {
  title?: string; description?: string;
  synthetic?: boolean;
  vacancyId: string; applyEmail?: string; applyUrl?: string; lastSeenMs?: number; ambiguousIdentity?: boolean;
}
const emailMember = (m: Member) => m.channel === 'email' && ['email_auto', 'email_needs_approval'].includes(m.disposition);
const kitMember = (m: Member) => m.channel === 'site' && m.disposition === 'kit';
const byLatest = (a: { id: string; posting: Posting }, b: { id: string; posting: Posting }) =>
  (b.posting.lastSeenMs ?? 0) - (a.posting.lastSeenMs ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Keep at most `max` items, taken round-robin across tracks (SANAD_TRACK_IDS order, each track in its own
 * order), so 250 sales vacancies cannot crowd out the only engineering one. The result keeps the input order. */
export function fairShareByTrack<T extends { job: { track: SanadTrack | null } }>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  const queues = new Map<string, T[]>();
  for (const item of items) {
    const key = item.job.track ?? '';
    const queue = queues.get(key);
    if (queue) queue.push(item); else queues.set(key, [item]);
  }
  const order = [...SANAD_TRACK_IDS, ''].filter(key => queues.has(key));
  const chosen = new Set<T>();
  for (let round = 0; chosen.size < max; round++) {
    let added = false;
    for (const key of order) {
      const queue = queues.get(key)!;
      if (round < queue.length && chosen.size < max) { chosen.add(queue[round]); added = true; }
    }
    if (!added) break;
  }
  return items.filter(item => chosen.has(item));
}
export interface AllocationSnapshot extends Pick<AllocationPlanInput, 'profiles' | 'jobs' | 'backstopLeft'> {
  digestYmd: string; reads: number;
}

export async function loadAllocationSnapshot(db: Firestore, opts: {
  nowMs: number; config: AllocConfig; policy: MatchPolicy; maxVacancies?: number; holidays?: ReadonlySet<string>;
}): Promise<AllocationSnapshot> {
  const { nowMs, config, policy, holidays } = opts;
  const digestYmd = digestYmdFor(nowMs, config, holidays);
  let reads = 0;
  const cache = new Map<string, DocumentSnapshot>();
  async function getAll(refs: DocumentReference[]): Promise<DocumentSnapshot[]> {
    const missing = [...new Map(refs.filter(r => !cache.has(r.path)).map(r => [r.path, r])).values()];
    for (let i = 0; i < missing.length; i += 100) {
      const snaps = await db.getAll(...missing.slice(i, i + 100)); reads += snaps.length;
      for (const snap of snaps) cache.set(snap.ref.path, snap);
    }
    return refs.map(r => cache.get(r.path)!);
  }
  const reader = { get: async (ref: DocumentReference) => (await getAll([ref]))[0] };
  const active = await db.collection('sanad_subscriptions').where('status', '==', 'active').limit(500).get();
  reads += active.size;
  const subscriptions = active.docs.map(d => ({ convId: d.id, sub: d.data() as Subscription }))
    .filter(({ sub }) => sub.endsAtMs != null && sub.endsAtMs > nowMs && sub.expiredAtMs == null && (sub.test !== true || config.includeTest));
  const conversations = await getAll(subscriptions.map(s => db.doc(`sanad_conversations/${s.convId}`)));
  const grants = await getAll(subscriptions.map(s => db.doc(`${OAUTH.tokens}/${s.convId}`)));
  // K1: a killed customer holds no vacancy slot another customer could use.
  const kills = await getAll(subscriptions.map(s => customerKillRef(db, s.convId)));
  const profiles: AllocationProfile[] = [];
  /** The job they chose in the guided chat (#170), once the way to apply for it was sent: it is not one of the jobs they pay for. */
  const hasAlready = new Map<string, string>();
  for (let i = 0; i < subscriptions.length; i++) {
    if (kills[i].data()?.killed === true) continue;
    const { convId, sub } = subscriptions[i], state = conversations[i].data()?.state as FunnelState | undefined;
    if (!state?.master?.hash || state.master.status !== 'approved' || !state.master.version) continue;
    if (!state || state.owner !== 'sanad' || state.stage !== 'active' || state.stoppedAtMs != null || erasureActive(state)) continue;
    const profile = toMatchProfile(state, convId);
    if (!profile) continue;
    if (state.guided?.routeSent && state.guided.chosen) hasAlready.set(convId, state.guided.chosen.vacancyId);
    profiles.push({ convId, scope: sub.test === true ? 'test' : 'live', profile,
      emailAllowed: state.applyConsent?.decision === 'granted' && customerGmailConnected(conversations[i].data(), grants[i].data()),
      dayRemaining: 0, blockedEmployerRoles: new Set() });
  }
  const days = await getAll(profiles.map(p => db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(p.scope, p.convId, digestYmd)}`)));
  profiles.forEach((p, i) => { p.dayRemaining = Math.max(0, config.perCustomerDayReservations - (days[i].data()?.reservations ?? 0)); });
  const backstopLeft: AllocationSnapshot['backstopLeft'] = { live: {}, test: {} }, jobs: AllocationJob[] = [];
  if (!profiles.length) return { profiles, jobs, backstopLeft, digestYmd, reads };
  const recent = await loadRecentMatchJobs(db, nowMs); reads += recent.read;
  const sorted = recent.jobs.filter(j => j.eligible && !j.ambiguousIdentity && j.roleId && j.employer.id
    && !judgeFreshness(j.earliestMs, nowMs, holidays, j.validThroughMs).expired)
    .map(job => ({ job, rankedProfiles: rankProfilesForJob(job, profiles.map(p => p.profile), { nowMs, policy, holidays }) }))
    .filter(j => j.rankedProfiles.length)
    .sort((a, b) => Number(judgeFreshness(b.job.earliestMs, nowMs, holidays).fresh) - Number(judgeFreshness(a.job.earliestMs, nowMs, holidays).fresh)
      || (b.job.earliestMs ?? -Infinity) - (a.job.earliestMs ?? -Infinity)
      || (a.job.vacancyId < b.job.vacancyId ? -1 : a.job.vacancyId > b.job.vacancyId ? 1 : 0));
  // One busy track cannot fill every slot: the cap is shared round-robin by track (each keeps its order).
  const matched = fairShareByTrack(sorted, Math.max(0, Math.floor(opts.maxVacancies ?? 200)));
  const vacancies = await getAll(matched.map(j => db.doc(`sanad_vacancies/${j.job.vacancyId}`)));
  // Vacancies are independent: build them 20 at a time (sequential awaits cost ~200 round trips at pilot size).
  // Results keep the matched order, so the plan stays deterministic.
  const built: (AllocationJob | null)[] = [];
  for (let start = 0; start < matched.length; start += 20) {
    const indexes = matched.slice(start, start + 20).map((_, k) => start + k);
    built.push(...await Promise.all(indexes.map(buildJob)));
  }
  jobs.push(...built.filter((j): j is AllocationJob => j !== null));
  return { profiles, jobs, backstopLeft, digestYmd, reads };

  async function buildJob(i: number): Promise<AllocationJob | null> {
    const data = vacancies[i].data();
    if (!data || !jobVisible(data)) return null;
    const job = matchJobFromVacancy(matched[i].job.vacancyId, data);
    if (!job.eligible || job.ambiguousIdentity || !job.employer.id || !job.roleId
      || job.roleId !== matched[i].job.roleId || job.employer.id !== matched[i].job.employer.id) return null;
    // Keep the cached ranking bound to the exact matching facts that produced it.
    if (JSON.stringify(job) !== JSON.stringify(matched[i].job)) return null;
    job.employer.confidential ||= data.confidential === true;
    const members = Object.entries((data.members ?? {}) as Record<string, Member>).filter(([, m]) => emailMember(m) || kitMember(m));
    // An oversized member set cannot safely establish a single source of contact.
    if (members.length > 10) return null;
    const postings = await getAll(members.map(([id]) => db.doc(`sanad_postings/${id}`)));
    const eligible = members.flatMap(([id, member], n) => {
      const posting = postings[n].data() as Posting | undefined;
      return posting && jobVisible(posting) && posting.vacancyId === job.vacancyId && posting.ambiguousIdentity !== true
        && ((emailMember(member) && emailMember(posting)) || (kitMember(member) && kitMember(posting))) ? [{ id, posting }] : [];
    }).sort(byLatest);
    if (eligible.some(({ posting }) => hasForeignWorkplace(posting.title, posting.description))) return null;
    const emails = eligible.filter(p => emailMember(p.posting));
    const inboxes = new Set(emails.map(p => p.posting.applyEmail?.trim().toLowerCase()).filter(Boolean));
    const email = job.eligibleEmail && emails.length === members.filter(([, m]) => emailMember(m)).length
      && emails.length > 0 && emails.every(p => p.posting.applyEmail?.trim()) && inboxes.size === 1
      ? { sourcePostingId: emails[0].id, inbox: emails[0].posting.applyEmail!.trim().toLowerCase() } : null;
    const kitSource = job.eligibleKit ? eligible.find(p => kitMember(p.posting) && p.posting.applyUrl) : null;
    const kit = kitSource ? { sourcePostingId: kitSource.id } : null;
    if (!email && !kit) return null;
    const employers = await Promise.all((['live', 'test'] as const).map(scope => readEmployer(db, reader, scope, job.employer.id!)));
    if (!employers[0] || !employers[1] || employers[0].id !== employers[1].id) return null;
    const canonicalEmployerId = employers[0].id;
    const ledgers = await getAll((['live', 'test'] as const).map(scope => db.doc(`${ALLOC_COL.vacancy}/${scopedKey(scope, job.vacancyId)}`)));
    const slotsLeft = { live: 0, test: 0 }, heldBy: AllocationJob['heldBy'] = { live: [], test: [] };
    // S2#5: a customer this vacancy was finally released for (declined, …) must not take a slot reservation refuses.
    const ranked = matched[i].rankedProfiles.flatMap(r => profiles.filter(p => p.convId === r.profileId));
    const priors = await getAll(ranked.map(p => db.doc(`${ALLOC_COL.allocations}/${allocationIdFor(p.scope, p.convId, job.vacancyId)}`)));
    const finals = ranked.filter((_, n) => { const prior = priors[n].data() as Allocation | undefined; return !!prior && finallyReleased(prior); });
    for (const [n, scope] of (['live', 'test'] as const).entries()) {
      const vacancy = (ledgers[n].data() as VacancyLedger | undefined) ?? { holders: {} };
      const employer = pruneEmployer(employers[n]!.data, nowMs);
      slotsLeft[scope] = Math.max(0, config.perVacancy - Object.keys(vacancy.holders).length);
      heldBy[scope] = [...Object.values(vacancy.holders).map(h => h.convId), ...finals.filter(p => p.scope === scope).map(p => p.convId),
        ...ranked.filter(p => p.scope === scope && hasAlready.get(p.convId) === job.vacancyId).map(p => p.convId)];
      const key: EmployerRole = `${canonicalEmployerId}|${job.roleId}`;
      backstopLeft[scope][key] = Math.max(0, config.perEmployerRole30d - (employer.roles[job.roleId] ?? []).length);
      for (const p of profiles.filter(p => p.scope === scope)) {
        const applied = employer.applied[appliedKey(p.convId, job.roleId)];
        if (applied?.activeAllocIds.length || inReapplyWindow(applied?.lastAtMs, nowMs, config.reapplyDays)) p.blockedEmployerRoles.add(key);
      }
    }
    return { job, canonicalEmployerId, email, kit, needsApproval: job.employer.confidential
      || Boolean(email && emails[0].posting.disposition === 'email_needs_approval'), slotsLeft, heldBy,
      rankedProfiles: matched[i].rankedProfiles };
  }
}
