import assert from 'node:assert/strict';
import { pickModerator, planPick, stateAfterPick, currentDistributionState, eligibleModerator, type DistributionState } from '../whatsapp/distribution-pick';
import { assignConversation } from '../whatsapp/assign';
import { businessYmd } from '../tz';
import type { Firestore } from 'firebase-admin/firestore';

async function main() {
  const now = Date.now();
  const user = { role: 'moderator', isActive: true, allowedBrands: ['cveeez'], shiftSchedule: { friday: { morning: true } } };
  const presence = { lastHeartbeatAt: { toMillis: () => now }, tabVisible: true };
  assert(eligibleModerator('a', user, presence, 'friday', 'morning', 'cveeez', now));
  for (const patch of [{ isActive: false }, { role: 'admin' }, { isTrainee: true }, { allowedBrands: ['promptmaster'] }, { shiftSchedule: {} }]) {
    assert.equal(eligibleModerator('a', { ...user, ...patch }, presence, 'friday', 'morning', 'cveeez', now), null);
  }
  assert.equal(eligibleModerator('a', user, { ...presence, tabVisible: false }, 'friday', 'morning', 'cveeez', now), null);
  assert.equal(eligibleModerator('a', user, presence, 'friday', 'evening', 'cveeez', now), null);
  assert.equal(eligibleModerator('a', user, presence, 'friday', 'morning', 'cveeez', now + 6 * 60_000), null);
  const roster = ['a', 'b', 'c', 'd'].map(uid => ({ uid, name: uid, role: 'moderator', allowedBrands: ['cveeez'] }));
  let state: DistributionState = currentDistributionState({}, now);
  for (let i = 0; i < 60; i++) {
    const before = JSON.stringify(state);
    const plan = planPick(roster, state, 'cveeez');
    assert.equal(JSON.stringify(state), before, 'pick is pure');
    state = stateAfterPick(state, plan.chosen!.uid, plan.rotation, now + i);
  }
  assert.equal(Math.max(...Object.values(state.counts)) - Math.min(...Object.values(state.counts)), 0);
  assert.equal(pickModerator([], state, 'cveeez'), null);
  assert.equal(pickModerator(roster, { ymd: businessYmd(now), counts: { a: 9 }, lastAssignedAt: { a: 4, b: 3, c: 2, d: 1 } }, 'cveeez')?.uid, 'a', 'turn order, not daily counts');
  assert.deepEqual(currentDistributionState({ ...state, ymd: '2000-01-01' }, now).counts, {});
  assert.deepEqual(currentDistributionState({ ...state, ymd: '2000-01-01' }, now).rotation, state.rotation, 'the turn survives the day change');

  // Serialized commits model Firestore retry isolation for 60 simultaneous AUTO callers.
  const docs = new Map<string, Record<string, unknown>>();
  const reads: string[] = [];
  let writes = 0;
  let tail = Promise.resolve();
  const db = {
    collection: (col: string) => ({ doc: (id: string) => ({ path: `${col}/${id}` }) }),
    runTransaction: (body: (tx: unknown) => Promise<unknown>) => {
      const job = tail.then(() => body({
        get: async (ref: { path: string }) => {
          reads.push(ref.path);
          return { exists: docs.has(ref.path), data: () => docs.get(ref.path) };
        },
        update: (ref: { path: string }, patch: Record<string, unknown>) => { writes++; docs.set(ref.path, { ...docs.get(ref.path), ...patch }); },
        set: (ref: { path: string }, data: Record<string, unknown>) => { writes++; docs.set(ref.path, data); },
        create: (ref: { path: string }, data: Record<string, unknown>) => { writes++; docs.set(ref.path, data); },
      }));
      tail = job.then(() => undefined, () => undefined);
      return job;
    },
  } as unknown as Firestore;
  for (let i = 0; i < 60; i++) docs.set(`whatsapp_conversations/${i}`, {});
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => assignConversation(db, {
    collection: 'whatsapp_conversations', conversationId: String(i), to: 'AUTO', brand: 'cveeez', roster, reason: 'new_conversation',
  })));
  assert(results.every(r => r.changed));
  const counts = docs.get('distribution_state/cveeez')!.counts as Record<string, number>;
  assert(Math.max(...Object.values(counts)) - Math.min(...Object.values(counts)) <= 1);
  assert(reads.every(p => p.startsWith('whatsapp_conversations/') || p === 'distribution_state/cveeez' || p === 'gateway_brands/cveeez'));
  docs.set('gateway_brands/cveeez', { status: 'stopped' });
  docs.set('whatsapp_conversations/stopped', {});
  assert.equal((await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'stopped', to: 'AUTO', brand: 'cveeez', roster, reason: 'new_conversation' })).reason, 'brand_stopped');
  assert.equal(docs.get('whatsapp_conversations/stopped')!.assignedModerator, undefined);
  docs.set('gateway_brands/cveeez', { status: 'active', whoReplies: ['b'] });
  assert.equal((await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'stopped', to: 'AUTO', brand: 'cveeez', roster, reason: 'new_conversation' })).assignedTo, 'b');
  docs.set('gateway_brands/cveeez', { status: 'active' });
  const call = (to: string | null, extra: Record<string, unknown> = {}) => assignConversation(db, {
    collection: 'whatsapp_conversations', conversationId: 'guard', to, reason: 'manual', ...extra,
  });
  assert.equal((await call('AI')).reason, 'not_found');
  docs.set('whatsapp_conversations/guard', { assignedModerator: 'a', ownerLocked: true, ownerModerator: 'a', ownerModeratorName: 'A' });
  assert.equal((await call('b', { expectedOwner: 'b' })).reason, 'owner_changed');
  assert.equal((await call('b')).reason, 'locked');
  assert.equal((await call('AUTO', { brand: 'cveeez', roster })).assignedTo, 'a');
  assert.equal((await call('b', { transferLock: true })).reason, 'brand_access_denied');
  docs.set('users/b', { role: 'moderator', isActive: true, allowedBrands: ['promptmaster'] });
  assert.equal((await call('b', { transferLock: true })).reason, 'brand_access_denied');
  docs.set('users/b', { role: 'moderator', isActive: true, allowedBrands: ['cveeez'] });
  assert.equal((await call('b', { transferLock: true, fields: { custom: 42 } })).changed, true);
  assert(!Object.hasOwn(docs.get('whatsapp_conversations/guard')!, 'custom'));
  // Disabled = isActive === false (what «تعطيل» writes); a legacy doc without the field is still an active account.
  for (const patch of [{ isActive: false }, { role: 'client' }, { role: 'designer' }]) {
    docs.set('users/invalid', { role: 'moderator', isActive: true, allowedBrands: ['cveeez'], ...patch });
    const before = writes;
    await assert.rejects(call('invalid', { transferLock: true }), { name: 'RangeError', message: /موظف نشط/ });
    docs.set('whatsapp_conversations/ineligible', {});
    const params = { collection: 'whatsapp_conversations', conversationId: 'ineligible', to: 'invalid', reason: 'escalation' };
    assert.deepEqual(await assignConversation(db, params), { changed: false, reason: 'target_ineligible' });
    await db.runTransaction(async tx => {
      assert.deepEqual(await assignConversation(db, { ...params, transaction: tx }), { changed: false, reason: 'target_ineligible' });
      assert.equal(writes, before, 'manual rejection and automatic no-op must not write');
      tx.update(db.collection('whatsapp_conversations').doc('ineligible'), { callerFact: true });
    });
    assert.equal(docs.get('whatsapp_conversations/ineligible')!.callerFact, true, 'automatic no-op allows the caller transaction to continue');
    assert.equal(writes, before + 1, 'only the caller fact is written');
  }
  for (const role of ['admin', 'moderator', 'team_leader', 'moderator_manager']) {
    docs.set('users/staff', { role, isActive: true, allowedBrands: ['cveeez'] });
    assert.equal((await call('staff', { transferLock: true })).changed, true);
  }
  assert(docs.get('whatsapp_conversations/guard')!.assignmentLog);
  assert.equal((await call('AI', { guard: () => false })).reason, 'precondition_failed');
  docs.set('whatsapp_conversations/empty', {});
  assert.equal((await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'empty',
    to: 'AUTO', brand: 'cveeez', roster: [], reason: 'new_conversation' })).reason, 'no_eligible_moderator');
  docs.set('gateway_conversations/brand', { brandId: 'promptmaster' });
  const realBrand = await assignConversation(db, { collection: 'gateway_conversations', conversationId: 'brand',
    to: 'AUTO', brand: 'cveeez', reason: 'new_conversation', roster: [...roster, { uid: 'pm', name: 'PM', role: 'moderator', allowedBrands: ['promptmaster'] }] });
  assert.equal(realBrand.assignedTo, 'pm');
  assert(docs.has('distribution_state/promptmaster'));
  assert(eligibleModerator('pm', { ...user, allowedBrands: ['promptmaster'] }, presence, 'friday', 'morning', undefined, now), 'roster eligibility does not prefilter brands');
  const created = await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'created',
    to: 'b', reason: 'mcp', createIfMissing: true });
  assert(created.changed);
  assert(!Object.hasOwn(docs.get('whatsapp_conversations/created')!, 'clientName'));
  assert(!Object.hasOwn(docs.get('whatsapp_conversations/created')!, 'custom'));
  assert.equal(docs.get('whatsapp_conversations/created')!.assignedToAi, false);
  assert.equal((await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'created',
    to: 'b', reason: 'mcp', createIfMissing: true })).reason, 'already_exists');
  await assert.rejects(call('AUTO'), /requires a brand/);
  // Brand taken away (owner decision Oct-2026): the owner keeps their own customer — e.g. the buyer
  // lock after their own sale — but nobody else can be handed a conversation of that brand.
  docs.set('users/pmOnly', { role: 'moderator', isActive: true, allowedBrands: ['promptmaster'] });
  docs.set('whatsapp_conversations/own', { assignedModerator: 'pmOnly' });
  assert.equal((await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'own', to: 'pmOnly', reason: 'sale_lock', expectedOwner: 'pmOnly' })).changed, true);
  docs.set('whatsapp_conversations/notOwn', { assignedModerator: 'a' });
  assert.equal((await assignConversation(db, { collection: 'whatsapp_conversations', conversationId: 'notOwn', to: 'pmOnly', reason: 'manual', transferLock: true })).reason, 'brand_access_denied');
  console.log('✓ pure fair rotation, daily reset, concurrent AUTO isolation, transaction reads, buyer/owner/brand guards and ownership-only writes');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
