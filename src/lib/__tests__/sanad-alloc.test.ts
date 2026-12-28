import './sanad-test-guard';
import assert from 'node:assert/strict';
import { DEFAULT_ALLOC_CONFIG as C, parseAllocConfig, cairoAt, digestYmdFor, inWorkingHours, isWorkingDay, nextWorkingYmd } from '../sanad/alloc/config';
import { allocationIdFor, inboxKeyFor, scopedKey, customerDayKey } from '../sanad/alloc/keys';
import { backstopPosition, DAY_MS, finallyReleased, historyFor, inReapplyWindow, isReofferable, pruneBackstop, recentInboxSends, recentInboxCustomers, isApplied, sweepReason } from '../sanad/alloc/decisions';
import { emptyEmployerLedger, mergeEmployerLedgers } from '../sanad/alloc/merge';
import type { Allocation, BackstopEntry, ReleaseReason } from '../sanad/alloc/types';
import type { Firestore } from 'firebase-admin/firestore';
import { dailyFixture } from './sanad-daily-fixtures';
import { DailyMemory } from './sanad-daily-memory';
import { authoriseSend, releaseAllocation } from '../sanad/alloc/ledger';

assert.deepEqual(parseAllocConfig({}), { ok: true, config: C });
assert.equal(C.enabled, false); assert.equal(C.includeTest, true);
// F14: a full half hour is required, including across an hour boundary.
assert.equal(parseAllocConfig({ runAtLocal: '12:10', ackDeadlineLocal: '13:00' }).ok, true);
// Two 10-minute allocate ticks must fit before ackDeadline − 30 min; a window between ticks never allocates.
assert.equal(parseAllocConfig({ runAtLocal: '12:11', ackDeadlineLocal: '13:00' }).ok, false);
assert.equal(parseAllocConfig({ runAtLocal: '12:29', ackDeadlineLocal: '13:00' }).ok, false);
assert.equal(parseAllocConfig({ runAtLocal: '08:51', ackDeadlineLocal: '09:30', workStartLocal: '09:00' }).ok, false);
// Exactly 30 minutes leaves an empty cron window (the cut-off is exclusive).
assert.equal(parseAllocConfig({ runAtLocal: '12:30', ackDeadlineLocal: '13:00' }).ok, false);
assert.equal(parseAllocConfig({ runAtLocal: '12:31', ackDeadlineLocal: '13:00' }).ok, false);
assert.equal(parseAllocConfig({ runAtLocal: '12:59', ackDeadlineLocal: '13:00' }).ok, false);
for (const [key, max, min] of [['perVacancy', 3, 1], ['perEmployerRole30d', 3, 1], ['perInbox7d', 10, 1],
  ['perCustomerDaySends', 5, 1], ['perCustomerDayReservations', 10, 1], ['reapplyDays', 365, 60]] as const) {
  for (const value of [min, max]) assert.equal(parseAllocConfig({ [key]: value }).ok, true, key);
  for (const value of [min - 1, max + 1, min + 0.5, '3', null, Infinity, NaN])
    assert.equal(parseAllocConfig({ [key]: value }).ok, false, `${key} cannot escape its bounds`);
}
for (const key of ['runAtLocal', 'ackDeadlineLocal', 'workStartLocal', 'workEndLocal'])
  for (const value of ['9:00', '24:00', '13:60', 'foo', null]) assert.equal(parseAllocConfig({ [key]: value }).ok, false);
for (const raw of [null, undefined, [], { workStartLocal: '17:00' }, { ackDeadlineLocal: '08:00' },
  { ackDeadlineLocal: '18:00' }, { runAtLocal: '13:00' }, { enabled: 'true' }]) assert.equal(parseAllocConfig(raw).ok, false);
const stripped = parseAllocConfig({ ...C, unexpected: 'dropped' });
assert(stripped.ok); assert(!('unexpected' in stripped.config));
assert.doesNotThrow(() => parseAllocConfig({ get perVacancy() { throw new Error('getter'); } }));
console.log('✓ config defaults, hard bounds, lower caps, time validation and unknown-key stripping');

assert.equal(cairoAt('2026-11-23', '13:00'), Date.parse('2026-11-23T11:00:00Z'));
assert.equal(cairoAt('2026-07-15', '13:00'), Date.parse('2026-07-15T10:00:00Z'));
assert.equal(cairoAt('2026-04-24', '13:00'), Date.parse('2026-04-24T10:00:00Z'), 'DST skip at midnight');
assert.equal(cairoAt('2026-10-30', '13:00'), Date.parse('2026-10-30T11:00:00Z'), 'DST rollback');
assert.equal(isWorkingDay('2026-11-27'), false); assert.equal(isWorkingDay('2026-11-28'), false);
assert.equal(isWorkingDay('2026-07-23'), false); assert.equal(isWorkingDay('2026-07-23', new Set()), true);
assert.equal(nextWorkingYmd('2026-11-26'), '2026-11-29');
assert.equal(nextWorkingYmd('2026-11-26', new Set(['2026-11-29'])), '2026-11-30');
for (const ymd of ['2026-11-23', '2026-07-15']) {
  assert.equal(digestYmdFor(cairoAt(ymd, '12:29'), C), ymd);
  assert.notEqual(digestYmdFor(cairoAt(ymd, '12:30'), C), ymd);
  assert.equal(inWorkingHours(cairoAt(ymd, '08:59'), C), false);
  assert.equal(inWorkingHours(cairoAt(ymd, '09:00'), C), true);
  assert.equal(inWorkingHours(cairoAt(ymd, '16:59'), C), true);
  assert.equal(inWorkingHours(cairoAt(ymd, '17:00'), C), false);
}
assert.equal(digestYmdFor(cairoAt('2026-11-26', '20:00'), C), '2026-11-29');
assert.equal(digestYmdFor(cairoAt('2026-11-27', '08:00'), C), '2026-11-29');
assert.equal(inWorkingHours(cairoAt('2026-11-27', '10:00'), C), false);
console.log('✓ Cairo winter/summer offsets, DST transitions, calendar and digest cutoff');

const reasons: ReleaseReason[] = ['ack_timeout', 'unapproved', 'kit_undelivered', 'declined', 'subscription_inactive',
  'vacancy_changed', 'send_failed', 'merged_over_cap', 'over_cap', 'admin'];
for (const reason of reasons) assert.equal(isReofferable(reason), ['ack_timeout', 'kit_undelivered', 'subscription_inactive', 'over_cap', 'merged_over_cap'].includes(reason));
assert.equal(isReofferable(null), false);
// S2#5: the planner skips exactly the releases reservation would refuse.
const rel = (releaseReason: ReleaseReason | null, channel: 'kit' | 'email' = 'kit', kitReoffers = 0, state: 'released' | 'reserved' = 'released') =>
  finallyReleased({ state, releaseReason, channel, kitReoffers });
assert.equal(rel('declined'), true); assert.equal(rel('vacancy_changed'), true);
assert.equal(rel('ack_timeout'), false); assert.equal(rel('kit_undelivered'), false);
assert.equal(rel('kit_undelivered', 'kit', 1), true); assert.equal(rel('kit_undelivered', 'email', 1), false);
assert.equal(rel('declined', 'kit', 0, 'reserved'), false);
// #180: a list that never left because a colleague had the chat does not cost the customer its jobs.
const excluded = (digestExclusionReason: string) => finallyReleased({ state: 'released', releaseReason: 'digest_excluded', channel: 'kit', digestExclusionReason });
for (const reason of ['handoff', 'gateway_control', 'owner_changed', 'funnel_paused']) assert.equal(excluded(reason), false, reason);
for (const reason of ['no_ready_items', 'blocked:pdf_gate', 'stopped']) assert.equal(excluded(reason), true, reason);
const now = cairoAt('2026-11-23', '10:00');
assert.equal(inReapplyWindow(now - 59 * DAY_MS, now, 60), true);
assert.equal(inReapplyWindow(now - 60 * DAY_MS, now, 60), false);
assert.equal(inReapplyWindow(now - 61 * DAY_MS, now, 60), false);
const entry = (allocId: string, state: BackstopEntry['state'], atMs: number): BackstopEntry => ({ allocId, state, atMs, convId: allocId });
const entries = [entry('z', 'reserved', now - 40 * DAY_MS), entry('b', 'consumed', now - 1),
  entry('a', 'delivered', now - 1), entry('old', 'consumed', now - 30 * DAY_MS)];
assert.deepEqual(pruneBackstop(entries, now).map(e => e.allocId), ['z', 'a', 'b']);
assert.equal(backstopPosition(entries, 'b', now), 2); assert.equal(backstopPosition(entries, 'old', now), -1);
// F4: application time retains the entry for 30 days; reservation time keeps its priority.
const appliedLater = { ...entry('first', 'consumed', now), reservedAtMs: now - 40 * DAY_MS };
assert.equal(backstopPosition([entry('second', 'reserved', now - DAY_MS), appliedLater], 'first', now), 0);
assert.equal(pruneBackstop([appliedLater], now + 29 * DAY_MS).length, 1);
assert.equal(pruneBackstop([appliedLater], now + 30 * DAY_MS).length, 0);
assert.equal(backstopPosition([{ ...appliedLater, allocId: 'b' }, { ...appliedLater, allocId: 'a' }], 'a', now), 0);
// F2/F13 and F10: only applications count; inbox history has an exclusive reapply boundary.
assert.deepEqual(['reserved', 'authorised', 'consumed', 'delivered'].map(state => isApplied({ state })), [false, true, true, true]);
assert.deepEqual(recentInboxCustomers({ old: now - 60 * DAY_MS, recent: now - 1 }, now, 60), { recent: now - 1 });
assert.deepEqual(recentInboxSends([now - 7 * DAY_MS, now - 1, now], now), [now - 1, now]);
const merged = mergeEmployerLedgers({ roles: { role: entries.slice(0, 2) }, applied: { c__role: { lastAtMs: 2, activeAllocIds: ['a'] } } },
  { roles: { role: [entries[1], entries[2]] }, applied: { c__role: { lastAtMs: 4, activeAllocIds: ['a', 'b'] } } });
assert.equal(merged.roles.role.length, 3); assert.deepEqual(merged.applied.c__role, { lastAtMs: 4, activeAllocIds: ['a', 'b'] });
assert.deepEqual(mergeEmployerLedgers(emptyEmployerLedger(), emptyEmployerLedger()), emptyEmployerLedger());
assert.equal(mergeEmployerLedgers({ roles: { r: [entries[3]] }, applied: {} }, emptyEmployerLedger(), now).roles.r.length, 0);
assert.equal(historyFor({ history: Array.from({ length: 20 }, (_, atMs) => ({ state: 'reserved', atMs, by: 'test' })) },
  { state: 'released', atMs: 20, by: 'test' }).length, 20);
assert.match(allocationIdFor('live', 'c', 'v'), /^al_[a-f0-9]{32}$/);
assert.notEqual(allocationIdFor('live', 'c', 'v'), allocationIdFor('test', 'c', 'v'));
assert.equal(inboxKeyFor(' HR@EXAMPLE.TEST '), inboxKeyFor('hr@example.test'));
assert.equal(scopedKey('live', 'v'), 'live__v'); assert.equal(customerDayKey('test', 'c', '2026-11-23'), 'test__c__2026-11-23');
const a = { state: 'reserved', channel: 'email', ackDeadlineMs: now, digestDeliveredAtMs: null, approvedAtMs: null,
  approvalDeadlineMs: now, deliverDeadlineMs: null } as Allocation;
assert.equal(sweepReason(a, now), 'ack_timeout');
assert.equal(sweepReason({ ...a, digestDeliveredAtMs: now }, now), 'unapproved');
assert.equal(sweepReason({ ...a, channel: 'kit', digestDeliveredAtMs: now, deliverDeadlineMs: now }, now), 'kit_undelivered');
assert.equal(sweepReason({ ...a, state: 'authorised', authLeaseUntilMs: now, needsReview: false }, now), 'review');
assert.equal(sweepReason({ ...a, state: 'authorised', authLeaseUntilMs: now, needsReview: true }, now), null);
console.log('✓ keys, re-offers, reapply boundary, stable backstop order, merge union, bounded history and sweep decisions');

async function reservationRefundCases() {
  for (const scope of ['live', 'test'] as const) for (const scenario of ['unsent', 'zero', 'missing', 'offered', 'sent', 'kit_delivered', 'declined'] as const) {
    const convId = 'refund_customer', digestYmd = '2026-11-23', atMs = cairoAt('2026-11-24', '13:00');
    const allocation = { ...a, allocId: 'refund', applicationId: 'refund_v1', scope, convId, digestYmd,
      employerId: 'employer', vacancyId: 'vacancy', roleId: 'role', history: [],
      consumedAtMs: scenario === 'sent' ? now : null, sendRef: scenario === 'sent' ? 'sent-ref' : null,
      deliveredAtMs: scenario === 'kit_delivered' ? now : null, deliveryRef: scenario === 'kit_delivered' ? 'kit-ref' : null,
      digestDeliveredAtMs: scenario === 'offered' ? now : null } as Allocation;
    const dayPath = `sanad_alloc_customer_day/${customerDayKey(scope, convId, digestYmd)}`;
    const otherDayPath = `sanad_alloc_customer_day/${customerDayKey(scope, convId, '2026-11-24')}`;
    const documents = new Map<string, Record<string, unknown>>([
      ['sanad_allocations/refund', allocation as unknown as Record<string, unknown>],
      ['sanad_employers/employer', {}],
      [dayPath, { reservations: scenario === 'zero' ? 0 : 5, sends: 2 }],
      [otherDayPath, { reservations: 3, sends: 1 }],
    ]);
    if (scenario === 'missing') documents.delete(dayPath);
    const db = { doc: (path: string) => ({ path }), runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      let wrote = false;
      const writes: (() => void)[] = [];
      const result = await work({
        get: async (ref: { path: string }) => {
          assert(!wrote, 'Firestore requires every read before the first write');
          return { exists: documents.has(ref.path), data: () => structuredClone(documents.get(ref.path)) };
        },
        set: (ref: { path: string }, data: Record<string, unknown>) => { wrote = true; writes.push(() => documents.set(ref.path, data)); },
        update: (ref: { path: string }, data: Record<string, unknown>) => { wrote = true;
          writes.push(() => { assert(documents.has(ref.path)); documents.set(ref.path, { ...documents.get(ref.path), ...data }); }); },
      });
      writes.forEach(write => write()); return result;
    } } as unknown as Firestore;
    const options = { reason: scenario === 'declined' ? 'declined' as const : 'ack_timeout' as const, by: 'test', atMs };
    assert.equal((await releaseAllocation(db, allocation.allocId, options)).status, 'updated');
    assert.equal(documents.get('sanad_allocations/refund')?.state, 'released');
    const expected = scenario === 'unsent' ? 4 : scenario === 'zero' ? 0 : 5;
    if (scenario === 'missing') assert(!documents.has(dayPath), 'a missing day ledger is not invented');
    else assert.deepEqual(documents.get(dayPath), { reservations: expected, sends: 2 }, `${scope}/${scenario}`);
    assert.deepEqual(documents.get(otherDayPath), { reservations: 3, sends: 1 }, 'refund belongs to digestYmd, not release day');
    assert.equal((await releaseAllocation(db, allocation.allocId, options)).status, 'already');
    if (scenario !== 'missing') assert.equal(documents.get(dayPath)?.reservations, expected, 'repeat release never refunds twice');
  }
  console.log('✓ transactional ack-timeout refunds, original day/scope, zero floor, idempotence and offered/sent exclusions');
}
async function reservationSafetyCases() {
  const { db } = new DailyMemory(), f = await dailyFixture(db);
  for (const change of ['master', 'legacy', 'agency', 'prohibition', 'subject', 'pending', 'unchanged']) {
    const x = await f.offer();
    const posting = db.doc('sanad_postings/' + x.a.sourcePostingId);
    if (change === 'master') await x.ref.update({ 'state.masterEmployers': ['Synthetic Employer'] });
    if (change === 'legacy') await db.doc('sanad_cv_masters/' + x.convId).update({
      'current.sections.experiences': [{ company: 'Synthetic Employer', end: 'present' }],
    });
    if (change === 'agency') {
      await x.ref.update({ 'state.profile.currentEmployer': 'Nileworks' });
      await posting.update({ description: 'Hiring for Nileworks' });
    }
    if (change === 'prohibition') await posting.update({ description: 'Do not send your CV by email' });
    if (change === 'subject') await db.doc('sanad_oauth_tokens/' + x.convId).update({ subjectId: 'old-subject' });
    if (change === 'pending') await x.ref.update({ gmailDisconnectPending: true });
    const result = await authoriseSend(db, x.a.allocId, { owner: 'test', nowMs: f.start });
    if (change === 'unchanged') assert.equal(result.status, 'authorised');
    else if (change === 'subject' || change === 'pending') {
      assert.deepEqual(result, { status: 'deferred', reason: 'gmail_disconnected' }, change);
      assert.equal((await f.allocation(x.a.allocId)).state, 'reserved');
    } else assert.deepEqual(result, { status: 'refused', reason: 'vacancy_changed' }, change);
  }
}
reservationRefundCases().then(reservationSafetyCases).catch(error => { console.error(error); process.exitCode = 1; });
