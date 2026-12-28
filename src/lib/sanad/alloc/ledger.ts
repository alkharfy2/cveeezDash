import { gatewayErasureActive } from '../gateway/ownership';
import { erasureActive } from '../funnel/erasure';
import type { Firestore, Transaction, DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import type { Subscription } from '../plans/types';
import type { FunnelState } from '../funnel/types';
import { SANAD_CV_MASTERS_COLLECTION, type MasterDoc } from '../cv/store';
import { currentMasterEmployers, toMatchProfile } from '../funnel/profile';
import { effectiveRoleId, matchJobFromVacancy } from '../match/job';
import { SANAD_ROLES } from '../jobs/roles';
import { resolveMatchPolicy } from '../match/policy';
import { matchJob, allocationEligible } from '../match/rank';
import { planGuaranteeProgress, type GuaranteeProgressInput } from '../plans/store';
import { readAllocConfig, cairoAt, digestYmdFor, inWorkingHours, nextCairoYmd, type AllocConfig } from './config';
import { allocationIdFor, appliedKey, customerDayKey, inboxKeyFor, scopedKey, suppressionReadIds, suppressionApplies } from './keys';
import { ALLOC_COL, type Allocation, type AllocScope, type EmployerLedger, type VacancyLedger,
  type CustomerDayLedger, type ReleaseReason, type OutcomeKind, type HoldingState, type InboxLedger } from './types';
import { emptyEmployerLedger } from './merge';
import { autopilotEffective, autopilotItemEligible } from '../daily/autopilot-policy';
import { readDailyConfig } from '../daily/config';
import { jobVisible, simulatorJobScope } from '../jobs/visibility';
import { customerGmailConnected, OAUTH } from '../gmail/oauth';
import { prohibitsEmail } from '../jobs/normalize';
import { hasStoredSafetyConflict, type RouteSafetyEvidence } from '../jobs/checks';
import type { Digest } from '../daily/types';
import type { TailoredRecord } from '../cv/application';
import { backstopPosition, finallyReleased, historyFor, inReapplyWindow, pruneEmployer, recentInboxSends, recentInboxCustomers, isApplied, sweepReason } from './decisions';

type Refusal = { status: 'refused'; reason: string };
type SimpleResult = { status: 'updated' | 'already' | 'stale' } | Refusal;
const refused = (reason: string): Refusal => ({ status: 'refused', reason });
const allocRef = (db: Firestore, id: string) => db.doc(`${ALLOC_COL.allocations}/${id}`);
const readAllocation = async (db: Firestore, tx: Transaction, id: string) => (await tx.get(allocRef(db, id))).data() as Allocation | undefined;
const paying = (sub: Subscription | undefined, nowMs: number) => sub?.status === 'active' && sub.endsAtMs != null && sub.endsAtMs > nowMs && sub.expiredAtMs == null;
/** #180: jobs are still reserved for a subscriber whose chat a colleague holds; whatever is applied for or sent waits (`funnelAllows`). */
export const listAllows = (state: FunnelState | undefined): state is FunnelState => state?.stage === 'active' && state.stoppedAtMs == null && !erasureActive(state);
const funnelAllows = (state: FunnelState | undefined) => state?.owner === 'sanad' && listAllows(state);

/** Five links are permitted; a sixth, a cycle or a missing endpoint is ambiguous. */
type EmployerReader = { get(ref: DocumentReference): Promise<DocumentSnapshot> };
export async function resolveCanonicalEmployer(db: Firestore, tx: EmployerReader, employerId: string): Promise<string | null> {
  let id = employerId;
  const seen = new Set<string>();
  for (let hops = 0; hops <= 5; hops++) {
    if (!id || id.includes('/') || seen.has(id)) return null;
    seen.add(id);
    const snap = await tx.get(db.doc(`sanad_employers/${id}`));
    if (!snap.exists) return null;
    const next: unknown = snap.data()!.mergedInto;
    if (next == null) return id;
    if (typeof next !== 'string') return null;
    id = next;
  }
  return null;
}

interface Member extends RouteSafetyEvidence { disposition: string; channel: string | null }
interface Vacancy extends Record<string, unknown> {
  synthetic?: boolean;
  employerId: string; roleId: string; track: Allocation['track']; eligible: boolean; ambiguousIdentity: boolean;
  eligibleEmail: boolean; eligibleKit: boolean; confidential?: boolean; members: Record<string, Member>;
}
interface Posting extends RouteSafetyEvidence {
  title?: string; description?: string;
  synthetic?: boolean;
  vacancyId: string; disposition: string; channel: string | null; applyEmail?: string | null; applyUrl?: string | null;
  updatedAtMs?: number; updatedAt?: { toMillis(): number }; confidential?: boolean; ambiguousIdentity?: boolean;
}
const emailEligible = (p: Member) => p.channel === 'email' && (p.disposition === 'email_auto' || p.disposition === 'email_needs_approval');
/** Reads the identified posting and every eligible email member; never blends their fields. */
async function readSource(db: Firestore, tx: Transaction, vacancyId: string, sourcePostingId: string, channel: Allocation['channel'], includeSynthetic: boolean) {
  const stored = (await tx.get(db.doc(`sanad_vacancies/${vacancyId}`))).data() as Vacancy | undefined;
  // S2#6: the ledger keys caps and reapply windows on the same role matching uses, never a stale stored one.
  const roleId = stored && effectiveRoleId(stored);
  const v: Vacancy | undefined = stored && { ...stored, roleId: roleId ?? '', track: roleId ? SANAD_ROLES[roleId].track : stored.track };
  if (v && !jobVisible(v, includeSynthetic)) return { reason: 'synthetic_excluded' } as const;
  if (!v?.eligible || !v.employerId || !v.roleId || v.ambiguousIdentity !== false) return { reason: 'ambiguous_identity' } as const;
  if (!(channel === 'email' ? v.eligibleEmail : v.eligibleKit)) return { reason: 'vacancy_ineligible' } as const;
  const member = v.members?.[sourcePostingId];
  if (!member || !(channel === 'email' ? emailEligible(member) : member.disposition === 'kit' && member.channel === 'site'))
    return { reason: 'source_ineligible' } as const;
  const p = (await tx.get(db.doc(`sanad_postings/${sourcePostingId}`))).data() as Posting | undefined;
  if (p && !jobVisible(p, includeSynthetic)) return { reason: 'synthetic_excluded' } as const;
  if (!p || p.vacancyId !== vacancyId || p.ambiguousIdentity === true
    || !(channel === 'email' ? emailEligible(p) : p.disposition === 'kit' && p.channel === 'site')) return { reason: 'source_ineligible' } as const;
  if (await hasStoredSafetyConflict(db, tx, p, vacancyId, v.members)) return { reason: 'unsafe_route' } as const;
  let inbox: string | null = null;
  if (channel === 'email') {
    inbox = p.applyEmail?.trim().toLowerCase() ?? null;
    if (prohibitsEmail((p.title ?? '') + '\n' + (p.description ?? ''))) return { reason: 'source_ineligible' } as const;
    if (!inbox) return { reason: 'source_ineligible' } as const;
    const ids = Object.entries(v.members).filter(([, m]) => emailEligible(m)).map(([id]) => id);
    if (ids.length > 10) return { reason: 'conflicting_contacts' } as const;
    const others = ids.filter(id => id !== sourcePostingId);
    const snaps = others.length ? await tx.getAll(...others.map(id => db.doc(`sanad_postings/${id}`))) : [];
    if (snaps.some(s => {
      const other = s.data() as Posting | undefined;
      return !other || !jobVisible(other, includeSynthetic) || other.vacancyId !== vacancyId || !emailEligible(other) || other.applyEmail?.trim().toLowerCase() !== inbox;
    })) return { reason: 'conflicting_contacts' } as const;
  } else if (!p.applyUrl) return { reason: 'source_ineligible' } as const;
  // Another member may have been ingested last. Recheck the selected source even on legacy vacancies.
  return { v: { ...v, description: [v.description, p.title, p.description].join('\n'),
    applyEmail: p.applyEmail ?? v.applyEmail, applyUrl: p.applyUrl ?? v.applyUrl }, p, inbox, reason: null } as const;
}

/** Follow both identity and ledger tombstones before using any employer cap. */
export async function readEmployer(db: Firestore, tx: EmployerReader, scope: AllocScope, storedId: string) {
  let id = await resolveCanonicalEmployer(db, tx, storedId);
  const seen = new Set<string>();
  for (let hops = 0; id && hops <= 5; hops++) {
    if (seen.has(id)) return null;
    seen.add(id);
    const ref = db.doc(`${ALLOC_COL.employer}/${scopedKey(scope, id)}`);
    const data = (await tx.get(ref)).data() as EmployerLedger | undefined;
    if (!data?.mergedInto) return { id, ref, data: data ?? emptyEmployerLedger() };
    id = await resolveCanonicalEmployer(db, tx, data.mergedInto);
  }
  return null;
}
interface Slots {
  vacancyRef: DocumentReference; vacancy: VacancyLedger; employerRef: DocumentReference; employer: EmployerLedger;
}
/** Match against current policy and canonical aliases, inside the caller's transaction. */
async function stillMatches(db: Firestore, tx: Transaction, vacancyId: string, vacancy: Vacancy,
  canonicalId: string, state: FunnelState, convId: string, nowMs: number) {
  const policy = resolveMatchPolicy((await tx.get(db.doc('sanad_config/match'))).data());
  const employer = (await tx.get(db.doc(`sanad_employers/${canonicalId}`))).data();
  // Already-active conversations can predate the approval projection.
  if (!state.masterEmployers && state.master?.status === 'approved') {
    const master = (await tx.get(db.collection(SANAD_CV_MASTERS_COLLECTION).doc(convId))).data() as MasterDoc | undefined;
    if (master?.status === 'approved' && master.current.hash === state.master.hash && master.current.sections?.experiences) {
      state = { ...state, masterEmployers: currentMasterEmployers(master.current.sections.experiences) };
    }
  }
  const profile = toMatchProfile(state, convId);
  if (!profile) return false;
  const job = matchJobFromVacancy(vacancyId, vacancy, employer);
  const r = matchJob(profile, job, { nowMs, policy });
  return allocationEligible(r, policy) && !r.freshness.expired;
}
function applicationBlock(a: Allocation, slots: Slots, now: number, c: { perEmployerRole30d: number; perVacancy: number; reapplyDays: number }) {
  const entries = slots.employer.roles[a.roleId] ?? [];
  const position = backstopPosition(entries, a.allocId, now);
  if (position < 0 || position >= c.perEmployerRole30d) return { reason: 'merged_over_cap', detail: 'merged_over_cap' } as const;
  if (entries.some(e => e.allocId !== a.allocId && e.convId === a.convId && isApplied(e))
    || inReapplyWindow(slots.employer.applied[appliedKey(a.convId, a.roleId)]?.lastAtMs, now, c.reapplyDays))
    return { reason: 'vacancy_changed', detail: 'reapply_window' } as const;
  if (entries.filter(e => e.allocId !== a.allocId && isApplied(e)).length >= c.perEmployerRole30d
    || Object.entries(slots.vacancy.holders).filter(([id, e]) => id !== a.allocId && isApplied(e)).length >= c.perVacancy)
    return { reason: 'over_cap', detail: 'over_cap' } as const;
  return null;
}
const allocationIdFromApplication = (id: string) => /^(.*)_v[1-9]\d*$/.exec(id)?.[1] ?? null;
async function readSlots(db: Firestore, tx: Transaction, a: Allocation, nowMs: number): Promise<Slots | null> {
  const employer = await readEmployer(db, tx, a.scope, a.employerId);
  if (!employer) return null;
  const vacancyRef = db.doc(`${ALLOC_COL.vacancy}/${scopedKey(a.scope, a.vacancyId)}`);
  const vacancy = (await tx.get(vacancyRef)).data() as VacancyLedger | undefined;
  return { vacancyRef, vacancy: vacancy ?? { holders: {} }, employerRef: employer.ref, employer: pruneEmployer(employer.data, nowMs) };
}
/** Writes only. Call after every read (including guarantee planning). */
function writeSlots(tx: Transaction, a: Allocation, slots: Slots, state: HoldingState | 'released', nowMs: number) {
  const { vacancy, employer } = slots, key = appliedKey(a.convId, a.roleId);
  const old = employer.applied[key] ?? { lastAtMs: null, activeAllocIds: [] };
  if (state === 'released') delete vacancy.holders[a.allocId];
  else {
    const oldHolder = vacancy.holders[a.allocId];
    vacancy.holders[a.allocId] = { convId: a.convId, state, atMs: isApplied({ state }) ? nowMs : oldHolder?.atMs ?? nowMs,
      reservedAtMs: oldHolder?.reservedAtMs ?? oldHolder?.atMs ?? nowMs };
  }
  employer.roles[a.roleId] = (employer.roles[a.roleId] ?? []).flatMap(e => e.allocId !== a.allocId ? [e]
    : state === 'released' ? [] : [{ ...e, state, reservedAtMs: e.reservedAtMs ?? e.atMs, atMs: isApplied({ state }) ? nowMs : e.atMs }]);
  // A durable acknowledgement can arrive after a later release removed the original holding.
  if ((state === 'delivered' || state === 'consumed') && !employer.roles[a.roleId].some(e => e.allocId === a.allocId))
    employer.roles[a.roleId].push({ allocId: a.allocId, convId: a.convId, state, atMs: nowMs, reservedAtMs: a.createdAtMs });
  employer.applied[key] = { lastAtMs: state === 'consumed' || state === 'delivered' ? Math.max(old.lastAtMs ?? 0, nowMs) : old.lastAtMs,
    activeAllocIds: state === 'consumed' || state === 'delivered' || state === 'released' ? old.activeAllocIds.filter(id => id !== a.allocId) : old.activeAllocIds };
  tx.set(slots.vacancyRef, vacancy);
  tx.set(slots.employerRef, pruneEmployer(employer, nowMs));
}
async function writeRelease(db: Firestore, tx: Transaction, a: Allocation, slots: Slots, reason: ReleaseReason, by: string, atMs: number) {
  // Unoffered timeouts and items we cannot offer/send refund the original digest day's slot.
  // Read before any writes; never refund a consumed or possibly sent item.
  const refundable = reason === 'content_changed' || reason === 'digest_excluded'
    || (reason === 'ack_timeout' && a.digestDeliveredAtMs === null);
  const dayRef = refundable && a.state === 'reserved'
    && a.consumedAtMs == null && a.deliveredAtMs == null && a.sendRef == null && a.deliveryRef == null
    ? db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(a.scope, a.convId, a.digestYmd)}`) : null;
  const day = dayRef ? (await tx.get(dayRef)).data() as CustomerDayLedger | undefined : undefined;
  writeSlots(tx, a, slots, 'released', atMs);
  if (dayRef && day) tx.update(dayRef, { reservations: Math.max(0, day.reservations - 1) });
  tx.set(allocRef(db, a.allocId), { ...a, state: 'released', releasedAtMs: atMs, releaseReason: reason,
    authLeaseUntilMs: null, authOwner: null, needsReview: false, updatedAtMs: atMs,
    history: historyFor(a, { state: 'released', atMs, by, reason }) });
}

export interface ReserveInput {
  convId: string; vacancyId: string; channel: 'email' | 'kit'; sourcePostingId: string; score: number;
  tieBreak: string; policyVersion: string; runId: string | null; nowMs: number; holidays?: ReadonlySet<string>;
  /** Staff simulator only: use today's ledger/day even outside the allocation clock window. */
  simToday?: boolean;
  runFence?: { runYmd: string; fence: number; owner: string };
}
export type ReserveResult = { status: 'reserved' | 'already'; allocId: string; version: number } | Refusal;
export async function reserveAllocation(db: Firestore, input: ReserveInput): Promise<ReserveResult> {
  return db.runTransaction(async tx => {
    const c = await readAllocConfig(db, tx), now = input.nowMs;
    if (input.runFence) {
      const f = input.runFence, run = (await tx.get(db.doc(`sanad_alloc_runs/${f.runYmd}`))).data();
      if (run?.state !== 'leased' || run.fence !== f.fence || run.owner !== f.owner || !(run.leaseUntilMs > now)) return refused('lost_lease');
    }
    const sub = (await tx.get(db.doc(`sanad_subscriptions/${input.convId}`))).data() as Subscription | undefined;
    if (!paying(sub, now)) return refused('subscription_inactive');
    const scope: AllocScope = sub!.test === true ? 'test' : 'live';
    if (scope === 'test' && !c.includeTest) return refused('test_excluded');
    const id = allocationIdFor(scope, input.convId, input.vacancyId), prior = await readAllocation(db, tx, id);
    if (prior && prior.state !== 'released') return { status: 'already', allocId: id, version: prior.version };
    if (prior && finallyReleased(prior)) return refused('final_release');
    const conversation = (await tx.get(db.doc(`sanad_conversations/${input.convId}`))).data();
    const state = conversation?.state as FunnelState | undefined;
    if (!listAllows(state)) return refused('funnel_inactive');
    if (input.channel === 'email' && state!.applyConsent?.decision !== 'granted') return refused('no_apply_consent');
    const grant = input.channel === 'email' ? (await tx.get(db.doc(`${OAUTH.tokens}/${input.convId}`))).data() : undefined;
    if (input.channel === 'email' && !customerGmailConnected(conversation, grant)) return refused('gmail_disconnected');
    const source = await readSource(db, tx, input.vacancyId, input.sourcePostingId, input.channel,
      simulatorJobScope(scope, conversation?.transport));
    if (source.reason) return refused(source.reason);
    const { v, p, inbox } = source;
    const emp = await readEmployer(db, tx, scope, v.employerId);
    if (!emp) return refused('ambiguous_identity');
    if (!(await stillMatches(db, tx, input.vacancyId, v, emp.id, state!, input.convId, now))) return refused('match_changed');
    if (inbox) {
      // Reading the barrier also fences a reservation racing a report or an admin confirmation.
      const barriers = await tx.getAll(...suppressionReadIds(scope, inboxKeyFor(inbox)).map(id => db.doc(`sanad_suppressed_inboxes/${id}`)));
      if (barriers.some(b => suppressionApplies(b.data(), scope, input.convId))) return refused('inbox_suppressed');
      const inboxLedger = (await tx.get(db.doc(`${ALLOC_COL.inbox}/${scopedKey(scope, inboxKeyFor(inbox))}`))).data() as InboxLedger | undefined;
      if (inReapplyWindow(inboxLedger?.customers?.[input.convId], now, c.reapplyDays)) return refused('customer_inbox_reapply');
    }
    const employer = pruneEmployer(emp.data, now), key = appliedKey(input.convId, v.roleId), applied = employer.applied[key];
    if (inReapplyWindow(applied?.lastAtMs, now, c.reapplyDays)) return refused('reapply_window');
    if (applied?.activeAllocIds.some(other => other !== id)) return refused('employer_role_active');
    const vacancyRef = db.doc(`${ALLOC_COL.vacancy}/${scopedKey(scope, input.vacancyId)}`);
    const vacancy = ((await tx.get(vacancyRef)).data() as VacancyLedger | undefined) ?? { holders: {} };
    if (Object.keys(vacancy.holders).length >= c.perVacancy) return refused('vacancy_full');
    if ((employer.roles[v.roleId] ?? []).length >= c.perEmployerRole30d) return refused('employer_role_full');
    const digestYmd = input.simToday && scope === 'test' && conversation?.transport === 'sim'
      ? businessYmd(now) : digestYmdFor(now, c, input.holidays);
    const dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(scope, input.convId, digestYmd)}`);
    const day = ((await tx.get(dayRef)).data() as CustomerDayLedger | undefined) ?? { reservations: 0, sends: 0 };
    if (day.reservations >= c.perCustomerDayReservations) return refused('customer_day_full');
    const version = (prior?.version ?? 0) + 1;
    const a: Allocation = {
      allocId: id, scope, convId: input.convId, vacancyId: input.vacancyId, sourcePostingId: input.sourcePostingId,
      sourcePostingUpdatedAtMs: p.updatedAtMs ?? p.updatedAt?.toMillis() ?? null, employerId: emp.id, vacancyEmployerId: v.employerId,
      roleId: v.roleId, track: v.track, channel: input.channel, applyInbox: inbox, inboxKey: inbox ? inboxKeyFor(inbox) : null,
      needsApproval: p.disposition === 'email_needs_approval' || Boolean(v.confidential), score: input.score, tieBreak: input.tieBreak,
      policyVersion: input.policyVersion, runId: input.runId, state: 'reserved', version, applicationId: `${id}_v${version}`, digestYmd,
      ackDeadlineMs: cairoAt(digestYmd, c.ackDeadlineLocal), approvalDeadlineMs: input.channel === 'email' ? cairoAt(digestYmd, c.workEndLocal) : null,
      deliverDeadlineMs: input.channel === 'kit' ? businessStartOfDayMsForYmd(nextCairoYmd(digestYmd)) : null,
      digestDeliveredAtMs: null, approvedAtMs: null, approvalMode: null, authorisedAtMs: null,
      authFence: prior?.authFence ?? 0, authLeaseUntilMs: null, authOwner: null, consumedAtMs: null, sendRef: null,
      deliveredAtMs: null, deliveryRef: null, submission: null, outcomes: {}, needsReview: false,
      kitReoffers: (prior?.kitReoffers ?? 0) + (prior?.releaseReason === 'kit_undelivered' ? 1 : 0),
      releasedAtMs: null, releaseReason: null, history: historyFor(prior ?? { history: [] }, { state: 'reserved', atMs: now, by: input.runId ?? 'allocator' }),
      createdAtMs: prior?.createdAtMs ?? now, updatedAtMs: now,
    };
    vacancy.holders[id] = { convId: input.convId, state: 'reserved', atMs: now, reservedAtMs: now };
    employer.roles[v.roleId] = [...(employer.roles[v.roleId] ?? []), { allocId: id, convId: input.convId, atMs: now, reservedAtMs: now, state: 'reserved' }];
    employer.applied[key] = { lastAtMs: applied?.lastAtMs ?? null, activeAllocIds: [...new Set([...(applied?.activeAllocIds ?? []), id])] };
    tx.set(allocRef(db, id), a); tx.set(vacancyRef, vacancy); tx.set(emp.ref, employer);
    tx.set(dayRef, { ...day, reservations: day.reservations + 1 });
    return { status: 'reserved', allocId: id, version };
  });
}

/** Read phase of delivery; the caller can append its own writes atomically. */
async function stageDigestDelivered(db: Firestore, tx: Transaction, applicationIds: string[], atMs: number): Promise<() => void> {
  const ids = [...new Set(applicationIds)], docs = await Promise.all(ids.map(id => {
    const allocId = allocationIdFromApplication(id);
    return allocId ? readAllocation(db, tx, allocId) : undefined;
  }));
  return () => {
    for (const [i, a] of docs.entries()) if (a?.applicationId === ids[i] && a.state === 'reserved' && a.digestDeliveredAtMs === null && a.ackDeadlineMs > atMs)
      tx.update(allocRef(db, a.allocId), { digestDeliveredAtMs: atMs, updatedAtMs: atMs });
  };
}
export async function markDigestDelivered(db: Firestore, applicationIds: string[], opts: { atMs: number; digestId?: string; tx?: Transaction }): Promise<void> {
  const update = async (tx: Transaction) => {
    const ref = opts.digestId ? db.collection('sanad_digests').doc(opts.digestId) : null;
    const digest = ref ? (await tx.get(ref)).data() : null;
    if (ref && (!digest || digest.status !== 'built' || digest.deliveredAtMs !== undefined)) return;
    const write = await stageDigestDelivered(db, tx, applicationIds, opts.atMs);
    write();
    if (ref) tx.update(ref, { deliveredAtMs: opts.atMs });
  };
  if (opts.tx) await update(opts.tx); else await db.runTransaction(update);
}
export async function markApproved(db: Firestore, applicationId: string, opts: { mode: 'customer' | 'autopilot'; by: string; atMs: number; convId?: string; subjectId?: string;
  autopilotDigestId?: string; simOnly?: boolean }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const allocId = allocationIdFromApplication(applicationId);
    const a = allocId ? await readAllocation(db, tx, allocId) : undefined;
    if (!a || a.applicationId !== applicationId) return refused('stale_version');
    if (a.state !== 'reserved') return refused('not_reserved_email');
    if (opts.convId !== undefined) {
      if (a.convId !== opts.convId) return refused('wrong_customer');
      const conv = (await tx.get(db.doc(`sanad_conversations/${a.convId}`))).data();
      if (!funnelAllows(conv?.state) || (conv && erasureActive(conv.state, conv.purge))) return refused('funnel_paused');
      if (opts.subjectId !== undefined && conv?.subjectId !== opts.subjectId) return refused('subject_changed');
      if (conv?.gateway) {
        const g = (await tx.get(db.doc(`gateway_conversations/${conv.gateway.conversationId}`))).data();
        if (g?.sanad?.owner !== 'sanad' || g.optedOut || g.sanad.stopped || g.sanad.stopRequestedAtMs != null
          || g.sanad.stopInboundAtMs != null || gatewayErasureActive(g.sanad)) return refused('funnel_paused');
      }
    }
    if (opts.autopilotDigestId !== undefined) {
      const [convSnap, digestSnap, recordSnap, subSnap, vacancySnap, postSnap, policySnap] = await tx.getAll(
        db.doc(`sanad_conversations/${a.convId}`), db.doc(`sanad_digests/${opts.autopilotDigestId}`),
        db.doc(`sanad_tailored/${applicationId}`), db.doc(`sanad_subscriptions/${a.convId}`),
        db.doc(`sanad_vacancies/${a.vacancyId}`), db.doc(`sanad_postings/${a.sourcePostingId}`), db.doc('sanad_config/match'));
      const conv = convSnap.data(), digest = digestSnap.data() as Digest | undefined, record = recordSnap.data() as TailoredRecord | undefined;
      const config = await readDailyConfig(db, tx), sub = subSnap.data() as Subscription | undefined;
      const hours = await readAllocConfig(db, tx);
      const item = digest?.items.find(i => i.allocId === a.allocId && i.applicationId === applicationId);
      const auto = conv?.state.autopilot;
      const simOnly = opts.simOnly === true && conv?.transport === 'sim';
      const includeSynthetic = simulatorJobScope(a.scope, conv?.transport);
      if (!jobVisible(vacancySnap.data(), includeSynthetic) || !jobVisible(postSnap.data(), includeSynthetic)) return refused('synthetic_excluded');
      if (opts.mode !== 'autopilot' || !conv || erasureActive(conv.state, conv.purge) || !autopilotEffective(conv.state, { ...config, enabled: config.enabled || simOnly })
        || (!simOnly && !inWorkingHours(opts.atMs, hours))
        || !paying(sub, opts.atMs) || (sub!.test ? 'test' : 'live') !== a.scope || (a.scope === 'test' && !config.testScope)
        || digest?.status !== 'built' || digest.convId !== a.convId || digest.subjectId !== conv.subjectId
        || digest.ymd !== businessYmd(opts.atMs) || digest.ymd !== a.digestYmd || digest.turnCommittedAtMs === undefined
        || digest.deliveredAtMs === undefined || opts.atMs < digest.deliveredAtMs + 2 * 60 * 60_000
        || auto?.onAtMs == null || auto.onAtMs >= digest.deliveredAtMs || (auto.offAtMs != null && auto.offAtMs >= digest.createdAtMs)
        || !item?.auto || !item.contentHash || !record || record.applicationId !== applicationId || record.convId !== a.convId
        || record.subjectId !== conv.subjectId || record.approval) return refused('autopilot_paused');
      if (record.status !== 'ready' || record.contentHash !== item.contentHash) {
        tx.update(allocRef(db, a.allocId), { needsReview: true, reviewReason: 'content_changed_after_approval', updatedAtMs: opts.atMs });
        return refused('content_changed_after_approval');
      }
      if (!autopilotItemEligible(a, record, vacancySnap.data()?.confidential === true || postSnap.data()?.confidential === true,
        resolveMatchPolicy(policySnap.data()).autopilotMinScore)) return refused('autopilot_paused');
      // Same transaction as the ledger approval: a STOP, off, edit or cancellation cannot slip between them.
      if (a.approvedAtMs !== null) return { status: 'already' };
      const deadline = a.approvalDeadlineMs;
      if (deadline === null || opts.atMs >= deadline || (a.digestDeliveredAtMs === null && opts.atMs >= a.ackDeadlineMs)) return refused('approval_deadline');
      tx.update(recordSnap.ref, { approval: { contentHash: item.contentHash, atMs: opts.atMs, by: 'autopilot' } });
    }
    if (a.approvedAtMs !== null) return { status: 'already' };
    const deadline = a.approvalDeadlineMs ?? (a.channel === 'kit' ? a.deliverDeadlineMs : null);
    if (deadline === null || opts.atMs >= deadline) return refused('approval_deadline');
    if (a.channel === 'kit' && opts.mode !== 'customer') return refused('customer_approval_required');
    if (opts.mode === 'autopilot' && a.needsApproval) return refused('customer_approval_required');
    // The 13:00 rule holds even if the sweeper hasn't run: a late approval can't revive an unacknowledged item.
    if (a.digestDeliveredAtMs === null && opts.atMs >= a.ackDeadlineMs) return refused('ack_deadline');
    tx.update(allocRef(db, a.allocId), { approvedAtMs: opts.atMs, digestDeliveredAtMs: a.digestDeliveredAtMs ?? opts.atMs, approvalMode: opts.mode, updatedAtMs: opts.atMs,
      history: historyFor(a, { state: a.state, atMs: opts.atMs, by: opts.by, reason: 'approved' }) });
    return { status: 'updated' };
  });
}
export async function releaseAllocation(db: Firestore, allocId: string, opts: { reason: ReleaseReason; by: string; atMs: number; applicationId?: string;
  digestExclusion?: { digestId: string; reason: string };
  bounceSuppression?: { id: string; revision: number } }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (opts.digestExclusion && a) {
      const digest = (await tx.get(db.doc(`sanad_digests/${opts.digestExclusion.digestId}`))).data();
      if (!digest || digest.convId !== a.convId || digest.ymd !== a.digestYmd
        || (digest.status === 'skipped' && digest.reason === 'awaiting_translation')
        || (digest.status === 'built' && digest.items?.some((i: { allocId: string; applicationId: string }) => i.allocId === allocId && i.applicationId === a.applicationId))
        || !['built', 'skipped'].includes(digest.status)) return refused('digest_not_sealed');
    }
    if (!a) return refused('not_found');
    if (opts.bounceSuppression) {
      const s = opts.bounceSuppression, data = (await tx.get(db.doc(`sanad_suppressed_inboxes/${s.id}`))).data();
      if ((data?.revision ?? 0) !== s.revision || !suppressionReadIds(a.scope, a.inboxKey ?? '').includes(s.id)
        || !suppressionApplies(data, a.scope, a.convId)) return { status: 'stale' };
    }
    if (opts.applicationId !== undefined && a.applicationId !== opts.applicationId) return refused('stale_version');
    if (a.state === 'released') return { status: 'already' };
    // An authorised item may already be at Gmail: only completeSend / resolveReview may end it (never a blind release).
    if (a.state !== 'reserved') return refused(a.state === 'authorised' ? 'in_flight_use_review' : 'not_releasable');
    const slots = await readSlots(db, tx, a, opts.atMs);
    if (!slots) return refused('ambiguous_identity');
    await writeRelease(db, tx, a, slots, opts.reason, opts.by, opts.atMs);
    if (opts.digestExclusion) tx.update(allocRef(db, allocId), { digestExclusionReason: opts.digestExclusion.reason });
    return { status: 'updated' };
  });
}

/** Explicit admin resolution only; the ordinary release path still refuses all in-flight sends. */
export type AuthoriseResult = { status: 'authorised'; fence: number; applyInbox: string; sourcePostingId: string; applicationId: string }
  | { status: 'deferred'; reason: string } | Refusal;
export async function authoriseSend(db: Firestore, allocId: string, opts: { owner: string; nowMs: number; leaseMs?: number; holidays?: ReadonlySet<string> }): Promise<AuthoriseResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId), now = opts.nowMs, defer = (reason: string): AuthoriseResult => ({ status: 'deferred', reason });
    if (!a || a.channel !== 'email' || (a.state !== 'reserved' && a.state !== 'authorised')) return refused('not_sendable');
    // A previously authorised attempt can have reached Gmail. No lease takeover or automatic resend, ever.
    if (a.state === 'authorised') {
      if (a.needsReview) return defer('needs_review');
      if (a.authLeaseUntilMs !== null && a.authLeaseUntilMs > now) return defer('live_lease');
      tx.update(allocRef(db, allocId), { needsReview: true, authLeaseUntilMs: null, authOwner: null, updatedAtMs: now });
      return defer('needs_review');
    }
    const c = await readAllocConfig(db, tx), slots = await readSlots(db, tx, a, now);
    if (!slots) return refused('ambiguous_identity');
    const release = async (reason: ReleaseReason, detail: string = reason): Promise<Refusal> => {
      await writeRelease(db, tx, a, slots, reason, opts.owner, now); return refused(detail);
    };
    const expired = sweepReason(a, now);
    if (expired && expired !== 'review') return release(expired);
    const sub = (await tx.get(db.doc(`sanad_subscriptions/${a.convId}`))).data() as Subscription | undefined;
    if (!paying(sub, now) || (sub!.test === true ? 'test' : 'live') !== a.scope) return release('subscription_inactive');
    const conversation = (await tx.get(db.doc(`sanad_conversations/${a.convId}`))).data();
    const state = conversation?.state as FunnelState | undefined;
    // STOP, erasure or a withdrawn apply consent end the item for good; a temporary hand-off to the team only waits.
    if (!state || state.stoppedAtMs != null || erasureActive(state) || state.stage === 'stopped'
      || state.stage === 'erased' || state.applyConsent?.decision !== 'granted') return release('declined');
    if (!funnelAllows(state)) return defer('funnel_paused');
    const grant = (await tx.get(db.doc(OAUTH.tokens + '/' + a.convId))).data();
    if (!customerGmailConnected(conversation, grant)) return defer('gmail_disconnected');
    const source = await readSource(db, tx, a.vacancyId, a.sourcePostingId, 'email', simulatorJobScope(a.scope, conversation?.transport));
    if (source.reason) return release('vacancy_changed');
    const currentEmployer = await resolveCanonicalEmployer(db, tx, source.v.employerId);
    const allocationEmployer = await resolveCanonicalEmployer(db, tx, a.employerId);
    if (!currentEmployer || currentEmployer !== allocationEmployer || source.v.roleId !== a.roleId || source.inbox !== a.applyInbox)
      return release('vacancy_changed');
    if (!(await stillMatches(db, tx, a.vacancyId, source.v, currentEmployer, state, a.convId, now))) return release('vacancy_changed');
    const block = applicationBlock(a, slots, now, c);
    if (block) return release(block.reason, block.detail);
    const inboxRef = db.doc(`${ALLOC_COL.inbox}/${scopedKey(a.scope, a.inboxKey!)}`);
    const inboxLedger = (await tx.get(inboxRef)).data() as InboxLedger | undefined;
    const sends = recentInboxSends(inboxLedger?.sends ?? [], now);
    const customers = recentInboxCustomers(inboxLedger?.customers ?? {}, now, c.reapplyDays);
    if (customers[a.convId] !== undefined) return release('vacancy_changed', 'customer_inbox_reapply');
    if (a.needsReview) return defer('needs_review');
    if (a.approvedAtMs === null || ((source.p.disposition === 'email_needs_approval' || source.v.confidential) && a.approvalMode !== 'customer')) return defer('not_approved');
    if (!inWorkingHours(now, c, opts.holidays)) return defer('outside_hours');
    if (a.scope === 'test' && !c.includeTest) return defer('test_excluded');
    const dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(a.scope, a.convId, businessYmd(now))}`);
    const day = ((await tx.get(dayRef)).data() as CustomerDayLedger | undefined) ?? { reservations: 0, sends: 0 };
    if (day.sends >= c.perCustomerDaySends) return defer('customer_day_cap');
    if (sends.length >= c.perInbox7d) return defer('inbox_cap');
    const leaseMs = opts.leaseMs ?? 90_000;
    if (!Number.isFinite(leaseMs) || leaseMs <= 0) return refused('invalid_lease');
    const fence = a.authFence + 1;
    writeSlots(tx, a, slots, 'authorised', now);
    tx.update(allocRef(db, allocId), { state: 'authorised', authFence: fence, authOwner: opts.owner,
      authLeaseUntilMs: now + leaseMs, authorisedAtMs: now, updatedAtMs: now,
      history: historyFor(a, { state: 'authorised', atMs: now, by: opts.owner }) });
    tx.set(inboxRef, { sends: [...sends, now], customers: { ...customers, [a.convId]: now } }); tx.set(dayRef, { ...day, sends: day.sends + 1 });
    return { status: 'authorised', fence, applyInbox: a.applyInbox!, sourcePostingId: a.sourcePostingId, applicationId: a.applicationId };
  });
}

/** Plan guarantee reads before touching any slots or allocation state. */
async function planConsumption(db: Firestore, tx: Transaction, a: Allocation, nowMs: number) {
  const slots = await readSlots(db, tx, a, nowMs);
  if (!slots) return null;
  const events: GuaranteeProgressInput[] = a.channel === 'kit' ? [{ kind: 'kit_delivered', atMs: nowMs }]
    : [{ kind: 'email_send', atMs: a.authorisedAtMs ?? nowMs }, { kind: 'approved_send', atMs: a.authorisedAtMs ?? nowMs }];
  const guarantee = a.scope === 'live' ? await planGuaranteeProgress(db, tx, a.convId, events) : () => {};
  // An email applied when it was authorised: a late completion or review must not restart the 30/60-day clocks.
  const appliedAtMs = a.channel === 'email' ? a.authorisedAtMs ?? nowMs : nowMs;
  return () => { writeSlots(tx, a, slots, a.channel === 'kit' ? 'delivered' : 'consumed', appliedAtMs); guarantee(); };
}
async function finishSend(db: Firestore, tx: Transaction, a: Allocation,
  opts: { result: 'sent' | 'failed_definite' | 'ambiguous'; sendRef?: string; nowMs: number; by: string }): Promise<SimpleResult> {
  if (opts.result === 'ambiguous') {
    tx.update(allocRef(db, a.allocId), { needsReview: true, authLeaseUntilMs: null, authOwner: null, updatedAtMs: opts.nowMs });
    return { status: 'updated' };
  }
  if (opts.result === 'failed_definite') {
    const slots = await readSlots(db, tx, a, opts.nowMs);
    if (!slots) return refused('ambiguous_identity');
    // Nothing reached the inbox: drop this customer's re-apply claim on it (the 7-day send count stays — conservative).
    const inboxRef = a.inboxKey ? db.doc(`${ALLOC_COL.inbox}/${scopedKey(a.scope, a.inboxKey)}`) : null;
    const inbox = inboxRef ? (await tx.get(inboxRef)).data() as InboxLedger | undefined : undefined;
    await writeRelease(db, tx, a, slots, 'send_failed', opts.by, opts.nowMs);
    if (inboxRef && inbox?.customers && inbox.customers[a.convId] === a.authorisedAtMs) {
      const { [a.convId]: _dropped, ...customers } = inbox.customers;
      tx.set(inboxRef, { ...inbox, customers });
    }
  } else {
    const write = await planConsumption(db, tx, a, opts.nowMs);
    if (!write) return refused('ambiguous_identity');
    write();
    tx.update(allocRef(db, a.allocId), { state: 'consumed', consumedAtMs: opts.nowMs, sendRef: opts.sendRef ?? a.sendRef,
      authLeaseUntilMs: null, authOwner: null, needsReview: false, updatedAtMs: opts.nowMs,
      history: historyFor(a, { state: 'consumed', atMs: opts.nowMs, by: opts.by }) });
  }
  return { status: 'updated' };
}
export async function completeSend(db: Firestore, allocId: string, opts: { fence: number; result: 'sent' | 'failed_definite' | 'ambiguous'; sendRef?: string; nowMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a || a.state !== 'authorised' || a.authFence !== opts.fence) return { status: 'stale' };
    return finishSend(db, tx, a, { ...opts, by: a.authOwner ?? 'sender' });
  });
}
/** Definitely never crossed the transport boundary: keep approval and reservations while a switch is off. */
export async function cancelAuthorisation(db: Firestore, allocId: string, opts: { fence: number; nowMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a || a.authFence !== opts.fence) return { status: 'stale' };
    if (a.state === 'reserved') return { status: 'already' };
    if (a.state !== 'authorised' || a.needsReview || a.authorisedAtMs == null || !a.inboxKey) return { status: 'stale' };
    const slots = await readSlots(db, tx, a, opts.nowMs);
    if (!slots) return refused('ambiguous_identity');
    const inboxRef = db.doc(`${ALLOC_COL.inbox}/${scopedKey(a.scope, a.inboxKey)}`);
    const dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(a.scope, a.convId, businessYmd(a.authorisedAtMs))}`);
    const [inboxSnap, daySnap] = await tx.getAll(inboxRef, dayRef);
    const inbox = inboxSnap.data() as InboxLedger | undefined, day = daySnap.data() as CustomerDayLedger | undefined;
    if (inbox) {
      const sends = [...inbox.sends], index = sends.indexOf(a.authorisedAtMs);
      if (index >= 0) sends.splice(index, 1);
      const customers = { ...inbox.customers };
      if (customers[a.convId] === a.authorisedAtMs) delete customers[a.convId];
      tx.set(inboxRef, { ...inbox, sends, customers });
    }
    if (day) tx.set(dayRef, { ...day, sends: Math.max(0, day.sends - 1) });
    const holder = slots.vacancy.holders[a.allocId];
    if (holder) holder.atMs = holder.reservedAtMs ?? a.createdAtMs;
    for (const entry of slots.employer.roles[a.roleId] ?? []) if (entry.allocId === a.allocId)
      entry.atMs = entry.reservedAtMs ?? a.createdAtMs;
    writeSlots(tx, a, slots, 'reserved', opts.nowMs);
    tx.update(allocRef(db, allocId), { state: 'reserved', authOwner: null, authLeaseUntilMs: null, authorisedAtMs: null,
      updatedAtMs: opts.nowMs, history: historyFor(a, { state: 'reserved', atMs: opts.nowMs, by: 'cancel_authorisation' }) });
    return { status: 'updated' };
  });
}
export async function resolveReview(db: Firestore, allocId: string, opts: { verdict: 'sent' | 'not_sent'; by: string; nowMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a?.needsReview || !['reserved', 'authorised'].includes(a.state)) return refused('not_in_review');
    if (a.state === 'reserved') {
      // A reserved item never crossed the mail boundary: staff cannot declare it sent.
      if (opts.verdict === 'sent') return refused('not_authorised');
      const slots = await readSlots(db, tx, a, opts.nowMs);
      if (!slots) return refused('ambiguous_identity');
      await writeRelease(db, tx, a, slots, a.reviewReason === 'content_changed_after_approval' ? 'content_changed' : 'admin', opts.by, opts.nowMs);
      return { status: 'updated' };
    }
    return finishSend(db, tx, a, { result: opts.verdict === 'sent' ? 'sent' : 'failed_definite', by: opts.by, nowMs: opts.nowMs });
  });
}
type KitBlock = { release: ReleaseReason; detail: string } | { refuse: string } | null;
/** Every gate a reserved kit must still pass. Reads only, so transport can run it before sending (review S2#4). */
async function kitBlock(db: Firestore, tx: Transaction, a: Allocation, now: number, c: AllocConfig, slots: Slots,
  kitApplyUrl?: string): Promise<KitBlock> {
  const release = (reason: ReleaseReason, detail: string = reason) => ({ release: reason, detail });
  const expired = sweepReason(a, now);
  if (expired && expired !== 'review') return release(expired);
  if (a.scope === 'test' && !c.includeTest) return { refuse: 'test_excluded' };
  const sub = (await tx.get(db.doc(`sanad_subscriptions/${a.convId}`))).data() as Subscription | undefined;
  if (!paying(sub, now) || (sub!.test === true ? 'test' : 'live') !== a.scope) return release('subscription_inactive');
  const conversation = (await tx.get(db.doc(`sanad_conversations/${a.convId}`))).data();
  const state = conversation?.state as FunnelState | undefined;
  if (!state || state.stoppedAtMs != null || erasureActive(state) || state.stage === 'stopped' || state.stage === 'erased')
    return release('declined');
  if (!funnelAllows(state)) return { refuse: 'funnel_paused' };
  const source = await readSource(db, tx, a.vacancyId, a.sourcePostingId, 'kit', simulatorJobScope(a.scope, conversation?.transport));
  if (source.reason) return release('vacancy_changed');
  const currentEmployer = await resolveCanonicalEmployer(db, tx, source.v.employerId);
  const allocationEmployer = await resolveCanonicalEmployer(db, tx, a.employerId);
  if (!currentEmployer || currentEmployer !== allocationEmployer || source.v.roleId !== a.roleId) return release('vacancy_changed');
  // S3#12: the prepared kit names one application link; a source that now points elsewhere needs a fresh kit.
  if (kitApplyUrl !== undefined && kitApplyUrl.trim() !== (source.p.applyUrl ?? '').trim()) return release('vacancy_changed', 'route_changed');
  if (!(await stillMatches(db, tx, a.vacancyId, source.v, currentEmployer, state, a.convId, now))) return release('vacancy_changed');
  const block = applicationBlock(a, slots, now, c);
  if (block) return release(block.reason, block.detail);
  if (a.deliverDeadlineMs === null) return { refuse: 'delivery_deadline' };
  return null;
}
/**
 * Read-only pre-transport gate for a reserved kit: source membership, canonical employer, role, link, match, expiry and
 * caps, exactly as delivery would check them. Returns the refusal reason, or null when the kit may be sent. Delivery
 * reconciliation (deliverKit's acknowledgement branch) stays unconditional: a document that left must be recorded.
 */
export async function kitTransportBlock(db: Firestore, tx: Transaction, a: Allocation, nowMs: number, kitApplyUrl: string): Promise<string | null> {
  if (a.state !== 'reserved' || a.channel !== 'kit') return null;
  const c = await readAllocConfig(db, tx), slots = await readSlots(db, tx, a, nowMs);
  if (!slots) return 'ambiguous_identity';
  const block = await kitBlock(db, tx, a, nowMs, c, slots, kitApplyUrl);
  // A paused funnel is the dispatcher's own gate (it skips the summary with that reason); the kit itself is still valid.
  return !block ? null : 'release' in block ? block.detail : block.refuse === 'funnel_paused' ? null : block.refuse;
}
export async function deliverKit(db: Firestore, applicationId: string, opts: { deliveryRef: string; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const allocId = allocationIdFromApplication(applicationId);
    const a = allocId ? await readAllocation(db, tx, allocId) : undefined, now = opts.atMs;
    if (!a || a.applicationId !== applicationId) return refused('stale_version');
    if (a?.state === 'delivered' && a.deliveryRef === opts.deliveryRef) return { status: 'already' };
    if (a.channel !== 'kit') return refused('not_reserved_kit');
    const ack = (await tx.get(db.doc(`sanad_outbox/${opts.deliveryRef}`))).data();
    // This is reconciliation of an acknowledged send, not permission for a new send.
    // Current STOP, subscription, vacancy or policy changes cannot undo a delivered document.
    if ((a.state === 'reserved' || (a.state === 'released' && a.releasedAtMs != null && a.releasedAtMs >= now))
      && ack?.kitDeliveryPending === true && ack.kitApplicationId === applicationId
      && ack.convId === a.convId && ack.kitDeliveryAtMs === now) {
      const write = await planConsumption(db, tx, a, now);
      if (!write) return refused('ambiguous_identity');
      write();
      tx.update(allocRef(db, a.allocId), { state: 'delivered', deliveredAtMs: now, deliveryRef: opts.deliveryRef, updatedAtMs: now,
        releasedAtMs: null, releaseReason: null,
        history: historyFor(a, { state: 'delivered', atMs: now, by: 'kit_delivery' }) });
      return { status: 'updated' };
    }
    if (a.state !== 'reserved') return refused('not_reserved_kit');
    const c = await readAllocConfig(db, tx), slots = await readSlots(db, tx, a, now);
    if (!slots) return refused('ambiguous_identity');
    const block = await kitBlock(db, tx, a, now, c, slots);
    if (block && 'release' in block) { await writeRelease(db, tx, a, slots, block.release, 'kit_delivery', now); return refused(block.detail); }
    if (block) return refused(block.refuse);
    const write = await planConsumption(db, tx, a, opts.atMs);
    if (!write) return refused('ambiguous_identity');
    write();
    tx.update(allocRef(db, a.allocId), { state: 'delivered', deliveredAtMs: opts.atMs, deliveryRef: opts.deliveryRef, updatedAtMs: opts.atMs,
      history: historyFor(a, { state: 'delivered', atMs: opts.atMs, by: 'kit_delivery' }) });
    return { status: 'updated' };
  });
}
export async function reportKitSubmission(db: Firestore, applicationId: string, opts: { itemRef: string; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const allocId = allocationIdFromApplication(applicationId);
    const a = allocId ? await readAllocation(db, tx, allocId) : undefined;
    if (!a || a.applicationId !== applicationId) return refused('stale_version');
    if (!a || a.state !== 'delivered' || a.channel !== 'kit') return refused('not_delivered');
    if (a.submission) return { status: 'already' };
    tx.update(allocRef(db, a.allocId), { submission: opts, updatedAtMs: opts.atMs });
    return { status: 'updated' };
  });
}
export async function recordOutcome(db: Firestore, allocId: string, opts: { kind: OutcomeKind; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a || (a.state !== 'consumed' && a.state !== 'delivered')) return refused('not_consumed');
    if (a.outcomes[opts.kind] !== undefined) return { status: 'already' };
    const write = opts.kind === 'interview' && a.scope === 'live'
      ? await planGuaranteeProgress(db, tx, a.convId, { kind: 'interview_reported', atMs: opts.atMs }) : () => {};
    write();
    tx.update(allocRef(db, allocId), { outcomes: { ...a.outcomes, [opts.kind]: opts.atMs }, updatedAtMs: opts.atMs });
    return { status: 'updated' };
  });
}

export async function sweepAllocations(db: Firestore, opts: {
  nowMs: number; budgetMs: number; limit: number;
  /** Elapsed-time source for the budget only; independent of nowMs. */
  elapsedNowMs?: () => number;
}): Promise<{ released: Partial<Record<ReleaseReason, number>>; flaggedReview: number; budgetExhausted: boolean }> {
  const result = { released: {} as Partial<Record<ReleaseReason, number>>, flaggedReview: 0, budgetExhausted: opts.budgetMs <= 0 };
  const elapsedNowMs = opts.elapsedNowMs ?? Date.now, started = elapsedNowMs();
  const withinBudget = () => elapsedNowMs() - started < opts.budgetMs;
  const limit = Math.min(500, Math.max(0, Math.floor(opts.limit)));
  if (!limit || !(opts.budgetMs > 0)) return result;
  const candidates = new Set<string>();
  for (const [state, field] of [['reserved', 'ackDeadlineMs'], ['reserved', 'approvalDeadlineMs'], ['reserved', 'deliverDeadlineMs'], ['authorised', 'authLeaseUntilMs']] as const) {
    if (!withinBudget()) break;
    const query = db.collection(ALLOC_COL.allocations).where('state', '==', state).where(field, '<=', opts.nowMs).orderBy(field).limit(Math.min(100, limit));
    let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    // Page past acknowledged/approved rows so they cannot permanently starve later expirations.
    while (candidates.size < limit && withinBudget()) {
      const snap = await (cursor ? query.startAfter(cursor) : query).get();
      for (const doc of snap.docs) if (sweepReason(doc.data() as Allocation, opts.nowMs)) candidates.add(doc.id);
      if (snap.size < Math.min(100, limit)) break;
      cursor = snap.docs[snap.size - 1];
    }
  }
  let handled = 0;
  for (const id of candidates) {
    if (handled >= limit || !withinBudget()) break;
    const outcome = await db.runTransaction(async tx => {
      const a = await readAllocation(db, tx, id);
      if (!a) return null;
      const reason = sweepReason(a, opts.nowMs);
      if (reason === 'review') {
        tx.update(allocRef(db, id), { needsReview: true, authLeaseUntilMs: null, authOwner: null, updatedAtMs: opts.nowMs });
      } else if (reason) {
        const slots = await readSlots(db, tx, a, opts.nowMs);
        if (!slots) return null;
        await writeRelease(db, tx, a, slots, reason, 'sweeper', opts.nowMs);
      }
      return reason;
    });
    handled++;
    if (outcome === 'review') result.flaggedReview++;
    else if (outcome) result.released[outcome] = (result.released[outcome] ?? 0) + 1;
  }
  result.budgetExhausted = !withinBudget();
  return result;
}
