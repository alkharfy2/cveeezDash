import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { setConversationStage } from '../whatsapp/stage-write';
import { isGatewayConversationId, buildGatewayLidConversationId, buildGatewayConversationId } from '../gateway/normalize';

// Gateway ids of both shapes are accepted (lid threads used to be refused: ~1 in 4 active threads).
assert.equal(isGatewayConversationId(buildGatewayConversationId('gw_cveeez_c26e4851', '201001234567')), true);
assert.equal(isGatewayConversationId(buildGatewayLidConversationId('gw_cveeez_c26e4851', '207305840832652@lid')), true);
assert.equal(isGatewayConversationId('gw_cveeez__lid_unknown'), false);
assert.equal(isGatewayConversationId('no-separator'), false);
assert.equal(isGatewayConversationId('__201001234567'), false);

function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const store = new Map(Object.entries(seed));
  return { store, collection: (c: string) => ({ doc: (id: string) => ({
    get: async () => ({ exists: store.has(c + '/' + id), data: () => store.get(c + '/' + id) }),
    set: async (data: Record<string, unknown>, opts?: { merge?: boolean }) => { store.set(c + '/' + id, opts?.merge ? { ...store.get(c + '/' + id), ...data } : data); },
  }) }) };
}
const actor = { uid: 'mod1', name: 'آية' };

async function main() {
  const db = fakeDb({ 'gateway_conversations/s__201001234567': { clientPhone: '+201001234567', brandId: 'cveeez', firstResponseAt: 1 } });
  const fs = db as unknown as Firestore;
  await assert.rejects(setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'sold' }, actor), /سجّل بيع/);
  await assert.rejects(setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'vip' }, actor), /غير معروفة/);
  // A thread that is not in this collection is refused — no phantom document is created.
  await assert.rejects(setConversationStage(fs, 'whatsapp_conversations', 's__201001234567', { stage: 'thinking' }, actor), /غير موجودة/);
  assert.equal(db.store.has('whatsapp_conversations/s__201001234567'), false);

  // بيفكر = عميل مهم → Lead exactly once.
  let leads = 0;
  const sendLead = async () => { leads++; return true; };
  const first = await setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'thinking' }, actor, { sendLead });
  assert.deepEqual(first, { stage: 'thinking', before: 'in_conversation', leadSent: true });
  const saved = db.store.get('gateway_conversations/s__201001234567') as Record<string, unknown>;
  assert.equal(saved.stageOverride, 'thinking');
  assert.equal(saved.stageSource, 'moderator');
  assert.equal(saved.stageOverrideByUid, 'mod1');
  assert.ok(saved.leadEventSentAt);
  assert.equal(saved.stageFollowUpDueAt, 0, 'entering بيفكر queues the reminder sequence');
  assert.equal(saved.stageFollowUp, null);
  await setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'in_conversation' }, actor, { sendLead });
  assert.equal((db.store.get('gateway_conversations/s__201001234567') as Record<string, unknown>).stageFollowUpDueAt, null, 'leaving بيفكر stops the reminders');
  await setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'thinking' }, actor, { sendLead });
  assert.equal(leads, 1, 'flipping stages never repeats the Lead');

  // خسران keeps its reason; leaving it clears the reason.
  await setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'lost', lostReason: 'السعر' }, actor);
  assert.equal((db.store.get('gateway_conversations/s__201001234567') as { lostReason: string }).lostReason, 'السعر');
  await setConversationStage(fs, 'gateway_conversations', 's__201001234567', { stage: 'in_conversation' }, actor);
  assert.equal((db.store.get('gateway_conversations/s__201001234567') as { lostReason: unknown }).lostReason, null);

  // Re-picking «بيفكر» on a thread that never got a due time (old migration value / classified before reminders) queues it.
  const db3 = fakeDb({ 'gateway_conversations/s__201004445556': { stageOverride: 'thinking', clientPhone: '+201004445556' } });
  await setConversationStage(db3 as unknown as Firestore, 'gateway_conversations', 's__201004445556', { stage: 'thinking' }, actor);
  assert.equal((db3.store.get('gateway_conversations/s__201004445556') as Record<string, unknown>).stageFollowUpDueAt, 0);

  // A thread that got a price quote derives «بيفكر» on its own — classifying it «بيفكر» must still send the Lead.
  const db4 = fakeDb({ 'gateway_conversations/s__201006667778': { clientPhone: '+201006667778', hasReceivedQuote: true } });
  let quoted = 0;
  const r4 = await setConversationStage(db4 as unknown as Firestore, 'gateway_conversations', 's__201006667778', { stage: 'thinking' }, actor, { sendLead: async () => { quoted++; return true; } });
  assert.equal(r4.before, 'thinking'); assert.equal(quoted, 1);

  // A failed Meta call is reported and not marked as sent (so a later «بيفكر» can retry).
  const db2 = fakeDb({ 'whatsapp_conversations/c1': { clientPhone: '01001234567' } });
  const r = await setConversationStage(db2 as unknown as Firestore, 'whatsapp_conversations', 'c1', { stage: 'thinking' }, actor, { sendLead: async () => { throw new Error('meta down'); } });
  assert.equal(r.leadSent, false);
  assert.equal((db2.store.get('whatsapp_conversations/c1') as Record<string, unknown>).leadEventSentAt, undefined);
  console.log('✓ stage writer: channel collection only, no phantom docs, Lead once on بيفكر, loss reason lifecycle; gateway lid ids accepted');
}
main().catch(e => { console.error(e); process.exit(1); });
