import type { Firestore, Transaction, DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import type { Subscription } from '../plans/types';
import type { FunnelState } from '../funnel/types';
import { planGuaranteeProgress, type GuaranteeProgressInput } from '../plans/store';
import { readAllocConfig, cairoAt, digestYmdFor, inWorkingHours, nextCairoYmd } from './config';
import { allocationIdFor, appliedKey, customerDayKey, inboxKeyFor, scopedKey } from './keys';
import { ALLOC_COL, type Allocation, type AllocScope, type EmployerLedger, type VacancyLedger,
  type CustomerDayLedger, type ReleaseReason, type OutcomeKind, type HoldingState } from './types';
import { emptyEmployerLedger } from './merge';
import { backstopPosition, historyFor, inReapplyWindow, isReofferable, pruneEmployer, recentInboxSends, sweepReason } from './decisions';

type Refusal = { status: 'refused'; reason: string };
type SimpleResult = { status: 'updated' | 'already' | 'stale' } | Refusal;
const refused = (reason: string): Refusal => ({ status: 'refused', reason });
const allocRef = (db: Firestore, id: string) => db.doc(`${ALLOC_COL.allocations}/${id}`);
const readAllocation = async (db: Firestore, tx: Transaction, id: string) => (await tx.get(allocRef(db, id))).data() as Allocation | undefined;
const paying = (sub: Subscription | undefined, nowMs: number) => sub?.status === 'active' && sub.endsAtMs != null && sub.endsAtMs > nowMs && sub.expiredAtMs == null;
const funnelAllows = (state: FunnelState | undefined) => state?.owner === 'sanad' && state.stage === 'active'
  && state.stoppedAtMs == null && state.erasureRequestedAtMs == null;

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

interface Member { disposition: string; channel: string | null }
interface Vacancy {
  employerId: string; roleId: string; track: Allocation['track']; eligible: boolean; ambiguousIdentity: boolean;
  eligibleEmail: boolean; eligibleKit: boolean; confidential?: boolean; members: Record<string, Member>;
}
interface Posting {
  vacancyId: string; disposition: string; channel: string | null; applyEmail?: string | null; applyUrl?: string | null;
  updatedAtMs?: number; updatedAt?: { toMillis(): number }; confidential?: boolean; ambiguousIdentity?: boolean;
}
const emailEligible = (p: Member) => p.channel === 'email' && (p.disposition === 'email_auto' || p.disposition === 'email_needs_approval');
/** Reads the identified posting and every eligible email member; never blends their fields. */
async function readSource(db: Firestore, tx: Transaction, vacancyId: string, sourcePostingId: string, channel: Allocation['channel']) {
  const v = (await tx.get(db.doc(`sanad_vacancies/${vacancyId}`))).data() as Vacancy | undefined;
  if (!v?.eligible || !v.employerId || !v.roleId || v.ambiguousIdentity !== false) return { reason: 'ambiguous_identity' } as const;
  if (!(channel === 'email' ? v.eligibleEmail : v.eligibleKit)) return { reason: 'vacancy_ineligible' } as const;
  const member = v.members?.[sourcePostingId];
  if (!member || !(channel === 'email' ? emailEligible(member) : member.disposition === 'kit' && member.channel === 'site'))
    return { reason: 'source_ineligible' } as const;
  const p = (await tx.get(db.doc(`sanad_postings/${sourcePostingId}`))).data() as Posting | undefined;
  if (!p || p.vacancyId !== vacancyId || p.ambiguousIdentity === true
    || !(channel === 'email' ? emailEligible(p) : p.disposition === 'kit' && p.channel === 'site')) return { reason: 'source_ineligible' } as const;
  let inbox: string | null = null;
  if (channel === 'email') {
    inbox = p.applyEmail?.trim().toLowerCase() ?? null;
    if (!inbox) return { reason: 'source_ineligible' } as const;
    const ids = Object.entries(v.members).filter(([, m]) => emailEligible(m)).map(([id]) => id);
    if (ids.length > 10) return { reason: 'conflicting_contacts' } as const;
    const others = ids.filter(id => id !== sourcePostingId);
    const snaps = others.length ? await tx.getAll(...others.map(id => db.doc(`sanad_postings/${id}`))) : [];
    if (snaps.some(s => {
      const other = s.data() as Posting | undefined;
      return !other || other.vacancyId !== vacancyId || !emailEligible(other) || other.applyEmail?.trim().toLowerCase() !== inbox;
    })) return { reason: 'conflicting_contacts' } as const;
  } else if (!p.applyUrl) return { reason: 'source_ineligible' } as const;
  return { v, p, inbox, reason: null } as const;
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
async function readSlots(db: Firestore, tx: Transaction, a: Allocation, nowMs: number): Promise<Slots | null> {
  const employer = await readEmployer(db, tx, a.scope, a.employerId);
  if (!employer) return null;
  const vacancyRef = db.doc(`${ALLOC_COL.vacancy}/${scopedKey(a.scope, a.vacancyId)}`);
  const vacancy = (await tx.get(vacancyRef)).data() as VacancyLedger | undefined;
  return { vacancyRef, vacancy: vacancy ?? { holders: {} }, employerRef: employer.ref, employer: pruneEmployer(employer.data, nowMs) };
}
/** Writes only. Call after every read (including guarantee planning). Reservations offered are never refunded. */
function writeSlots(tx: Transaction, a: Allocation, slots: Slots, state: HoldingState | 'released', nowMs: number) {
  const { vacancy, employer } = slots, key = appliedKey(a.convId, a.roleId);
  const old = employer.applied[key] ?? { lastAtMs: null, activeAllocIds: [] };
  if (state === 'released') delete vacancy.holders[a.allocId];
  else vacancy.holders[a.allocId] = { convId: a.convId, state, atMs: vacancy.holders[a.allocId]?.atMs ?? nowMs };
  employer.roles[a.roleId] = (employer.roles[a.roleId] ?? []).flatMap(e => e.allocId !== a.allocId ? [e]
    : state === 'released' ? [] : [{ ...e, state }]);
  employer.applied[key] = { lastAtMs: state === 'consumed' || state === 'delivered' ? Math.max(old.lastAtMs ?? 0, nowMs) : old.lastAtMs,
    activeAllocIds: state === 'consumed' || state === 'delivered' || state === 'released' ? old.activeAllocIds.filter(id => id !== a.allocId) : old.activeAllocIds };
  tx.set(slots.vacancyRef, vacancy);
  tx.set(slots.employerRef, pruneEmployer(employer, nowMs));
}
function writeRelease(db: Firestore, tx: Transaction, a: Allocation, slots: Slots, reason: ReleaseReason, by: string, atMs: number) {
  writeSlots(tx, a, slots, 'released', atMs);
  tx.set(allocRef(db, a.allocId), { ...a, state: 'released', releasedAtMs: atMs, releaseReason: reason,
    authLeaseUntilMs: null, authOwner: null, needsReview: false, updatedAtMs: atMs,
    history: historyFor(a, { state: 'released', atMs, by, reason }) });
}

export interface ReserveInput {
  convId: string; vacancyId: string; channel: 'email' | 'kit'; sourcePostingId: string; score: number;
  tieBreak: string; policyVersion: string; runId: string | null; nowMs: number; holidays?: ReadonlySet<string>;
}
export type ReserveResult = { status: 'reserved' | 'already'; allocId: string; version: number } | Refusal;
export async function reserveAllocation(db: Firestore, input: ReserveInput): Promise<ReserveResult> {
  return db.runTransaction(async tx => {
    const c = await readAllocConfig(db, tx), now = input.nowMs;
    const sub = (await tx.get(db.doc(`sanad_subscriptions/${input.convId}`))).data() as Subscription | undefined;
    if (!paying(sub, now)) return refused('subscription_inactive');
    const scope: AllocScope = sub!.test === true ? 'test' : 'live';
    if (scope === 'test' && !c.includeTest) return refused('test_excluded');
    const id = allocationIdFor(scope, input.convId, input.vacancyId), prior = await readAllocation(db, tx, id);
    if (prior && prior.state !== 'released') return { status: 'already', allocId: id, version: prior.version };
    if (prior && !isReofferable(prior.releaseReason)) return refused('final_release');
    const state = (await tx.get(db.doc(`sanad_conversations/${input.convId}`))).data()?.state as FunnelState | undefined;
    if (!funnelAllows(state)) return refused('funnel_inactive');
    if (input.channel === 'email' && state!.applyConsent?.decision !== 'granted') return refused('no_apply_consent');
    const source = await readSource(db, tx, input.vacancyId, input.sourcePostingId, input.channel);
    if (source.reason) return refused(source.reason);
    const { v, p, inbox } = source;
    const emp = await readEmployer(db, tx, scope, v.employerId);
    if (!emp) return refused('ambiguous_identity');
    const employer = pruneEmployer(emp.data, now), key = appliedKey(input.convId, v.roleId), applied = employer.applied[key];
    if (inReapplyWindow(applied?.lastAtMs, now, c.reapplyDays)) return refused('reapply_window');
    if (applied?.activeAllocIds.some(other => other !== id)) return refused('employer_role_active');
    const vacancyRef = db.doc(`${ALLOC_COL.vacancy}/${scopedKey(scope, input.vacancyId)}`);
    const vacancy = ((await tx.get(vacancyRef)).data() as VacancyLedger | undefined) ?? { holders: {} };
    if (Object.keys(vacancy.holders).length >= c.perVacancy) return refused('vacancy_full');
    if ((employer.roles[v.roleId] ?? []).length >= c.perEmployerRole30d) return refused('employer_role_full');
    const digestYmd = digestYmdFor(now, c, input.holidays), dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(scope, input.convId, digestYmd)}`);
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
      releasedAtMs: null, releaseReason: null, history: historyFor(prior ?? { history: [] }, { state: 'reserved', atMs: now, by: input.runId ?? 'allocator' }),
      createdAtMs: prior?.createdAtMs ?? now, updatedAtMs: now,
    };
    vacancy.holders[id] = { convId: input.convId, state: 'reserved', atMs: now };
    employer.roles[v.roleId] = [...(employer.roles[v.roleId] ?? []), { allocId: id, convId: input.convId, atMs: now, state: 'reserved' }];
    employer.applied[key] = { lastAtMs: applied?.lastAtMs ?? null, activeAllocIds: [...new Set([...(applied?.activeAllocIds ?? []), id])] };
    tx.set(allocRef(db, id), a); tx.set(vacancyRef, vacancy); tx.set(emp.ref, employer);
    tx.set(dayRef, { ...day, reservations: day.reservations + 1 });
    return { status: 'reserved', allocId: id, version };
  });
}

export async function markDigestDelivered(db: Firestore, allocIds: string[], opts: { atMs: number }): Promise<void> {
  await db.runTransaction(async tx => {
    const ids = [...new Set(allocIds)], docs = await Promise.all(ids.map(id => readAllocation(db, tx, id)));
    for (const a of docs) if (a?.state === 'reserved' && a.digestDeliveredAtMs === null)
      tx.update(allocRef(db, a.allocId), { digestDeliveredAtMs: opts.atMs, updatedAtMs: opts.atMs });
  });
}
export async function markApproved(db: Firestore, allocId: string, opts: { mode: 'customer' | 'autopilot'; by: string; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a || a.state !== 'reserved' || a.channel !== 'email') return refused('not_reserved_email');
    if (a.approvedAtMs !== null) return { status: 'already' };
    if (a.approvalDeadlineMs === null || opts.atMs >= a.approvalDeadlineMs) return refused('approval_deadline');
    if (opts.mode === 'autopilot' && a.needsApproval) return refused('customer_approval_required');
    tx.update(allocRef(db, allocId), { approvedAtMs: opts.atMs, approvalMode: opts.mode, updatedAtMs: opts.atMs,
      history: historyFor(a, { state: a.state, atMs: opts.atMs, by: opts.by, reason: 'approved' }) });
    return { status: 'updated' };
  });
}
export async function releaseAllocation(db: Firestore, allocId: string, opts: { reason: ReleaseReason; by: string; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a) return refused('not_found');
    if (a.state === 'released') return { status: 'already' };
    // An authorised item may already be at Gmail: only completeSend / resolveReview may end it (never a blind release).
    if (a.state !== 'reserved') return refused(a.state === 'authorised' ? 'in_flight_use_review' : 'not_releasable');
    const slots = await readSlots(db, tx, a, opts.atMs);
    if (!slots) return refused('ambiguous_identity');
    writeRelease(db, tx, a, slots, opts.reason, opts.by, opts.atMs);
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
    const release = (reason: ReleaseReason, detail: string = reason): Refusal => {
      writeRelease(db, tx, a, slots, reason, opts.owner, now); return refused(detail);
    };
    const sub = (await tx.get(db.doc(`sanad_subscriptions/${a.convId}`))).data() as Subscription | undefined;
    if (!paying(sub, now) || (sub!.test === true ? 'test' : 'live') !== a.scope) return release('subscription_inactive');
    const state = (await tx.get(db.doc(`sanad_conversations/${a.convId}`))).data()?.state as FunnelState | undefined;
    // STOP, erasure or a withdrawn apply consent end the item for good; a temporary hand-off to the team only waits.
    if (!state || state.stoppedAtMs != null || state.erasureRequestedAtMs != null || state.stage === 'stopped'
      || state.stage === 'erased' || state.applyConsent?.decision !== 'granted') return release('declined');
    if (!funnelAllows(state)) return defer('funnel_paused');
    const source = await readSource(db, tx, a.vacancyId, a.sourcePostingId, 'email');
    if (source.reason) return release('vacancy_changed');
    const currentEmployer = await resolveCanonicalEmployer(db, tx, source.v.employerId);
    const allocationEmployer = await resolveCanonicalEmployer(db, tx, a.employerId);
    if (!currentEmployer || currentEmployer !== allocationEmployer || source.v.roleId !== a.roleId || source.inbox !== a.applyInbox)
      return release('vacancy_changed');
    const position = backstopPosition(slots.employer.roles[a.roleId] ?? [], a.allocId, now);
    if (position < 0 || position >= c.perEmployerRole30d) return release('merged_over_cap');
    if (inReapplyWindow(slots.employer.applied[appliedKey(a.convId, a.roleId)]?.lastAtMs, now, c.reapplyDays))
      return release('vacancy_changed', 'reapply_window');
    if (a.needsReview) return defer('needs_review');
    if (a.approvedAtMs === null || ((source.p.disposition === 'email_needs_approval' || source.v.confidential) && a.approvalMode !== 'customer')) return defer('not_approved');
    if (!inWorkingHours(now, c, opts.holidays)) return defer('outside_hours');
    if (a.scope === 'test' && !c.includeTest) return defer('test_excluded');
    const dayRef = db.doc(`${ALLOC_COL.customerDay}/${customerDayKey(a.scope, a.convId, businessYmd(now))}`);
    const day = ((await tx.get(dayRef)).data() as CustomerDayLedger | undefined) ?? { reservations: 0, sends: 0 };
    if (day.sends >= c.perCustomerDaySends) return defer('customer_day_cap');
    const inboxRef = db.doc(`${ALLOC_COL.inbox}/${scopedKey(a.scope, a.inboxKey!)}`);
    const sends = recentInboxSends((await tx.get(inboxRef)).data()?.sends ?? [], now);
    if (sends.length >= c.perInbox7d) return defer('inbox_cap');
    const leaseMs = opts.leaseMs ?? 90_000;
    if (!Number.isFinite(leaseMs) || leaseMs <= 0) return refused('invalid_lease');
    const fence = a.authFence + 1;
    writeSlots(tx, a, slots, 'authorised', now);
    tx.update(allocRef(db, allocId), { state: 'authorised', authFence: fence, authOwner: opts.owner,
      authLeaseUntilMs: now + leaseMs, authorisedAtMs: now, updatedAtMs: now,
      history: historyFor(a, { state: 'authorised', atMs: now, by: opts.owner }) });
    tx.set(inboxRef, { sends: [...sends, now] }); tx.set(dayRef, { ...day, sends: day.sends + 1 });
    return { status: 'authorised', fence, applyInbox: a.applyInbox!, sourcePostingId: a.sourcePostingId, applicationId: a.applicationId };
  });
}

/** Plan guarantee reads before touching any slots or allocation state. */
async function planConsumption(db: Firestore, tx: Transaction, a: Allocation, nowMs: number) {
  const slots = await readSlots(db, tx, a, nowMs);
  if (!slots) return null;
  const events: GuaranteeProgressInput[] = a.channel === 'kit' ? [{ kind: 'kit_delivered', atMs: nowMs }]
    : [{ kind: 'email_send', atMs: nowMs }, { kind: 'approved_send', atMs: nowMs }];
  const guarantee = a.scope === 'live' ? await planGuaranteeProgress(db, tx, a.convId, events) : () => {};
  return () => { writeSlots(tx, a, slots, a.channel === 'kit' ? 'delivered' : 'consumed', nowMs); guarantee(); };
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
    writeRelease(db, tx, a, slots, 'send_failed', opts.by, opts.nowMs);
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
export async function resolveReview(db: Firestore, allocId: string, opts: { verdict: 'sent' | 'not_sent'; by: string; nowMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a?.needsReview || a.state !== 'authorised') return refused('not_in_review');
    return finishSend(db, tx, a, { result: opts.verdict === 'sent' ? 'sent' : 'failed_definite', by: opts.by, nowMs: opts.nowMs });
  });
}
export async function deliverKit(db: Firestore, allocId: string, opts: { deliveryRef: string; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (a?.state === 'delivered' && a.deliveryRef === opts.deliveryRef) return { status: 'already' };
    if (!a || a.channel !== 'kit' || a.state !== 'reserved') return refused('not_reserved_kit');
    if (a.deliverDeadlineMs === null || opts.atMs >= a.deliverDeadlineMs) return refused('delivery_deadline');
    const write = await planConsumption(db, tx, a, opts.atMs);
    if (!write) return refused('ambiguous_identity');
    write();
    tx.update(allocRef(db, allocId), { state: 'delivered', deliveredAtMs: opts.atMs, deliveryRef: opts.deliveryRef, updatedAtMs: opts.atMs,
      history: historyFor(a, { state: 'delivered', atMs: opts.atMs, by: 'kit_delivery' }) });
    return { status: 'updated' };
  });
}
export async function reportKitSubmission(db: Firestore, allocId: string, opts: { itemRef: string; atMs: number }): Promise<SimpleResult> {
  return db.runTransaction(async tx => {
    const a = await readAllocation(db, tx, allocId);
    if (!a || a.state !== 'delivered' || a.channel !== 'kit') return refused('not_delivered');
    if (a.submission) return { status: 'already' };
    tx.update(allocRef(db, allocId), { submission: opts, updatedAtMs: opts.atMs });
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

export async function sweepAllocations(db: Firestore, opts: { nowMs: number; budgetMs: number; limit: number }): Promise<{ released: Partial<Record<ReleaseReason, number>>; flaggedReview: number }> {
  const result = { released: {} as Partial<Record<ReleaseReason, number>>, flaggedReview: 0 }, started = Date.now();
  const limit = Math.min(500, Math.max(0, Math.floor(opts.limit)));
  if (!limit || !(opts.budgetMs > 0)) return result;
  const candidates = new Set<string>();
  for (const [state, field] of [['reserved', 'ackDeadlineMs'], ['reserved', 'approvalDeadlineMs'], ['reserved', 'deliverDeadlineMs'], ['authorised', 'authLeaseUntilMs']] as const) {
    if (Date.now() - started >= opts.budgetMs) break;
    const query = db.collection(ALLOC_COL.allocations).where('state', '==', state).where(field, '<=', opts.nowMs).orderBy(field).limit(Math.min(100, limit));
    let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    // Page past acknowledged/approved rows so they cannot permanently starve later expirations.
    while (candidates.size < limit && Date.now() - started < opts.budgetMs) {
      const snap = await (cursor ? query.startAfter(cursor) : query).get();
      for (const doc of snap.docs) if (sweepReason(doc.data() as Allocation, opts.nowMs)) candidates.add(doc.id);
      if (snap.size < Math.min(100, limit)) break;
      cursor = snap.docs[snap.size - 1];
    }
  }
  let handled = 0;
  for (const id of candidates) {
    if (handled >= limit || Date.now() - started >= opts.budgetMs) break;
    const outcome = await db.runTransaction(async tx => {
      const a = await readAllocation(db, tx, id);
      if (!a) return null;
      const reason = sweepReason(a, opts.nowMs);
      if (reason === 'review') {
        tx.update(allocRef(db, id), { needsReview: true, authLeaseUntilMs: null, authOwner: null, updatedAtMs: opts.nowMs });
      } else if (reason) {
        const slots = await readSlots(db, tx, a, opts.nowMs);
        if (!slots) return null;
        writeRelease(db, tx, a, slots, reason, 'sweeper', opts.nowMs);
      }
      return reason;
    });
    handled++;
    if (outcome === 'review') result.flaggedReview++;
    else if (outcome) result.released[outcome] = (result.released[outcome] ?? 0) + 1;
  }
  return result;
}
