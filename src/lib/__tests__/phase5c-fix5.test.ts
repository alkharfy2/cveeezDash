import assert from 'node:assert/strict';
import { Timestamp, type Firestore, type DocumentReference } from 'firebase-admin/firestore';
import { assignConversation } from '../whatsapp/assign';
import { saveGatewayOutboundMessage } from '../gateway/save';
import { moveIfStillWaiting } from '../whatsapp/escalation-transfer';
import { transferIfStillReleasable } from '../server/ownership-handoff-guard';
import { escalateAiConversation } from '../whatsapp/ai-handoff';
import { resetFunnelTestConversation } from '../funnel/reset-test';
import { sendFunnelMessage } from '../funnel/runtime';

const docs = new Map<string, Record<string, unknown>>();
let writes: string[] = [];
const ref = (collection: string, id: string) => ({ path: `${collection}/${id}`,
  get: async () => ({ exists: docs.has(`${collection}/${id}`), data: () => docs.get(`${collection}/${id}`) }) });
const db = {
  collection: (collection: string) => ({ doc: (id: string) => ref(collection, id) }),
  runTransaction: async (body: (tx: unknown) => Promise<unknown>) => {
    const pending = new Map<string, Record<string, unknown>>();
    writes = [];
    const write = (r: { path: string }, patch: Record<string, unknown>) => {
      if (pending.has(r.path)) throw new Error('Second write to ' + r.path);
      writes.push(r.path); pending.set(r.path, { ...docs.get(r.path), ...patch });
    };
    const result = await body({
      get: async (r: { path: string }) => {
        assert.equal(pending.size, 0, 'all reads precede writes');
        return { exists: docs.has(r.path), data: () => docs.get(r.path) };
      }, update: write, set: write,
    });
    for (const [path, data] of pending) docs.set(path, data);
    return result;
  },
} as unknown as Firestore;
const conversation = 'whatsapp_conversations/c';
async function main() {
  docs.set('users/sender', { role: 'moderator', isActive: true, allowedBrands: ['cveeez'] });
  docs.set('gateway_conversations/c', {});
  const outbound = { session: 'session', customerPhone: '201000000000', providerMessageId: 'outbound',
    conversationId: 'c', brandId: 'cveeez', text: 'message', sentBy: 'sender', sentByName: 'Sender' };
  const deps = { db, assignConversation, supersedeGatewaySuggestions: async () => undefined };
  await saveGatewayOutboundMessage(outbound, deps);
  assert.equal(docs.get('gateway_conversations/c')!.assignedModerator, 'sender');
  assert.equal(writes.filter(p => p === 'gateway_conversations/c').length, 1);
  await saveGatewayOutboundMessage({ ...outbound, conversationId: 'new', providerMessageId: 'new' }, deps);
  assert.equal(docs.get('gateway_conversations/new')!.assignedModerator, 'sender');
  assert(docs.get('gateway_conversations/new')!.assignmentLog);
  assert.equal(writes.filter(p => p === 'gateway_conversations/new').length, 1);

  docs.set(conversation, { assignedModerator: 'owner', lastMessageDirection: 'inbound' });
  const reference = { path: conversation, parent: { id: 'whatsapp_conversations' }, id: 'c' } as DocumentReference;
  assert(await moveIfStillWaiting(reference, 'owner', {
    assignedModerator: 'sender', assignedModeratorName: 'Sender', needsCoverage: false,
    transferredFrom: 'owner', escalationHistory: ['transfer'],
  }, db));
  assert.deepEqual(writes, [conversation]);
  assert.equal(docs.get(conversation)!.assignedModerator, 'sender');
  assert.equal(docs.get(conversation)!.transferredFrom, 'owner');
  docs.set(conversation, { assignedModerator: 'owner', needsCoverage: true, lastMessageDirection: 'outbound' });
  assert.equal(await moveIfStillWaiting(reference, 'owner', { assignedModerator: 'sender', transferredFrom: 'owner' }, db), false);
  assert.deepEqual(writes, []);

  docs.set(conversation, { assignedModerator: 'owner', needsCoverage: true, lastMessageDirection: 'inbound',
    unreadCount: 1, lastMessageAt: Timestamp.now() });
  docs.set('moderator_presence/owner', { tabVisible: true, lastHeartbeatAt: Timestamp.now() });
  assert.equal(await transferIfStillReleasable(db, reference, 'owner', { id: 'sender', name: 'Sender' }), false);
  assert.deepEqual(writes, []);
  assert.equal(docs.get(conversation)!.needsCoverage, true);
  assert(!Object.hasOwn(docs.get(conversation)!, 'transferredFrom'));

  docs.set(conversation, { assignedModerator: 'buyer', ownerLocked: true, ownerModerator: 'buyer' });
  assert.equal((await escalateAiConversation(db, 'c')).reason, 'locked');
  assert.deepEqual(writes, [conversation]);
  assert.equal(docs.get(conversation)!.escalated, true);
  assert.equal(docs.get(conversation)!.needsCoverage, true);
  assert.equal(docs.get(conversation)!.assignedModerator, 'buyer');

  docs.set(conversation, { assignedModerator: 'buyer', ownerLocked: true, ownerModerator: 'buyer',
    funnelState: { stepId: 'old' }, escalated: true });
  assert.equal((await resetFunnelTestConversation(db, 'c', 'admin')).reason, 'locked');
  assert.deepEqual(writes, [conversation]);
  assert.equal(docs.get(conversation)!.funnelState, null);
  assert.equal(docs.get(conversation)!.escalated, false);
  assert.equal(docs.get(conversation)!.assignedModerator, 'buyer');
  docs.set(conversation, { paymentConfirmed: true });
  await assert.rejects(resetFunnelTestConversation(db, 'c', 'admin'), /payment_guard/);
  assert.deepEqual(writes, []);

  let sends = 0, checks = 0;
  const sendDeps = { sendMessage: async () => { sends++; return 'receipt'; } };
  const gate = async () => { checks++; return { allowed: false, reason: 'human_active' }; };
  const now = Date.parse('2026-10-09T02:00:00+03:00');
  for (const payment of [{ funnelState: { vars: { __awaitingPayment: '1' } } }, { awaitingPaymentReview: true }, { paymentConfirmed: true }]) {
    assert.equal(await sendFunnelMessage(sendDeps, 'phone', { kind: 'text', text: 'receipt' },
      { ...payment, lastHumanReplyAt: now }, 'c', gate, now), 'receipt');
  }
  assert.equal(sends, 3); assert.equal(checks, 0);
  assert.equal(await sendFunnelMessage(sendDeps, 'phone', { kind: 'text', text: 'sales' }, {}, 'c', gate, now), null);
  assert.equal(sends, 3); assert.equal(checks, 1);
  console.log('✓ strict single-write transactions: gateway existing/new, shift transfer, handoff refusal, locked escalation, unconditional reset; payment/receipt/delivery at 02:00 with human active; refusal skips');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
