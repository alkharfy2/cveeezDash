import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AssignmentReason } from '../whatsapp/assignment-log';
import type { Firestore } from 'firebase-admin/firestore';
import { assignConversation } from '../whatsapp/assign';
import { escalateAiConversation } from '../whatsapp/ai-handoff';
import { saveGatewayOutboundMessage } from '../gateway/save';
import { handleManualAssignment } from '../whatsapp/manual-assignment';

const docs = new Map<string, Record<string, unknown>>();
const patches: Record<string, unknown>[] = [];
const db = {
  collection: (collection: string) => ({ doc: (id: string) => ({ path: collection + '/' + id,
    get: async () => ({ exists: docs.has(collection + '/' + id), data: () => docs.get(collection + '/' + id) }),
  }) }),
  runTransaction: async (body: (tx: unknown) => Promise<unknown>) => body({
    get: async (ref: { path: string }) => ({ exists: docs.has(ref.path), data: () => docs.get(ref.path) }),
    update: (ref: { path: string }, patch: Record<string, unknown>) => {
      patches.push(patch); docs.set(ref.path, { ...docs.get(ref.path), ...patch });
    },
    set: (ref: { path: string }, patch: Record<string, unknown>, opts?: { merge: boolean }) => {
      patches.push(patch); docs.set(ref.path, { ...(opts?.merge ? docs.get(ref.path) : {}), ...patch });
    },
  }),
} as unknown as Firestore;
const gatewayDeps = { db, assignConversation, supersedeGatewaySuggestions: async () => undefined };
const outbound = { session: 'session', customerPhone: '201000000000', providerMessageId: 'outbound',
  conversationId: 'c', brandId: 'cveeez', text: 'persisted', sentBy: 'sender', sentByName: 'Sender' };
const locked = { assignedModerator: null, ownerLocked: true, ownerModerator: 'buyer', ownerModeratorName: 'Buyer' };
async function main() {
  docs.set('users/sender', { role: 'moderator', isActive: true, allowedBrands: ['cveeez'] });
  docs.set('gateway_conversations/c', { ...locked, needsCoverage: true });
  await saveGatewayOutboundMessage(outbound, gatewayDeps);
  let conv = docs.get('gateway_conversations/c')!;
  assert.equal(conv.assignedModerator, null, 'buyer lock refuses takeover');
  assert.equal(conv.lastMessage, 'persisted');
  assert.equal(conv.needsCoverage, false);
  assert(conv.firstModeratorReplyAt && conv.messageCount);
  assert(docs.has('gateway_messages/waha:session:outbound'));

  // Exercise a guard refusal separately through explicit assignment dependency injection.
  docs.set('gateway_conversations/c', { needsCoverage: true });
  await saveGatewayOutboundMessage(outbound, { ...gatewayDeps,
    assignConversation: async () => ({ changed: false, reason: 'precondition_failed' }),
  });
  assert.equal(docs.get('gateway_conversations/c')!.lastMessage, 'persisted');
  assert.equal(docs.get('gateway_conversations/c')!.needsCoverage, false);

  await saveGatewayOutboundMessage({ ...outbound, conversationId: 'new', providerMessageId: 'new' }, gatewayDeps);
  conv = docs.get('gateway_conversations/new')!;
  assert.equal(conv.assignedModerator, 'sender');
  assert.equal(conv.assignedModeratorName, 'Sender');
  assert.equal(conv.assignedToAi, false);
  assert(conv.assignmentLog);
  assert.equal(conv.lastMessage, 'persisted');
  await saveGatewayOutboundMessage({ ...outbound, conversationId: 'automated', sentBy: 'AI' }, gatewayDeps);
  assert(!Object.hasOwn(docs.get('gateway_conversations/automated')!, 'assignedModerator'));

  docs.set('whatsapp_conversations/c', { ...locked, assignedModerator: 'buyer' });
  assert.equal((await escalateAiConversation(db, 'c')).reason, 'locked');
  conv = docs.get('whatsapp_conversations/c')!;
  assert.equal(conv.assignedModerator, 'buyer');
  assert.equal(conv.escalated, true);
  assert.equal(conv.needsCoverage, true);
  assert(conv.coverageSince && conv.escalatedAt);
  for (const reason of ['precondition_failed', 'not_found']) {
    await escalateAiConversation(db, 'c', { assignConversation: async () => ({ changed: false, reason }) });
    assert.equal(docs.get('whatsapp_conversations/c')!.escalated, true);
  }

  const deps = { db: () => db,
    assignModerator: async (conversationId: string, moderatorId: string, moderatorName: string,
      collection = 'whatsapp_conversations', reason: AssignmentReason = 'manual', by?: string | null, transferLock = false) => {
      const result = await assignConversation(db, { collection, conversationId, to: moderatorId, name: moderatorName, reason, by, transferLock });
      if (!result.changed) throw new Error(result.reason);
    },
    addConversationNote: async () => 'note',
  };
  const transfer = { action: 'transfer' as const, conversationId: 'c', moderatorId: 'sender', moderatorName: 'Sender' };
  assert.equal((await handleManualAssignment(transfer, { role: 'moderator', uid: 'sender' }, 'whatsapp_conversations', deps)).status, 403);
  assert.equal(docs.get('whatsapp_conversations/c')!.assignedModerator, 'buyer');
  assert.equal((await handleManualAssignment(transfer, { role: 'moderator_manager', uid: 'manager' }, 'whatsapp_conversations', deps)).status, 200);
  conv = docs.get('whatsapp_conversations/c')!;
  assert.equal(conv.assignedModerator, 'sender');
  assert.equal(conv.ownerModerator, 'sender');
  docs.set('whatsapp_conversations/c', { ...locked, assignedModerator: 'buyer' });
  assert.equal((await handleManualAssignment({ ...transfer, action: 'assign' }, { role: 'admin', uid: 'manager' }, 'whatsapp_conversations', deps)).status, 200);
  assert.equal(docs.get('whatsapp_conversations/c')!.assignedModerator, 'sender');
  assert(patches.every(patch => !Object.hasOwn(patch, 'custom')));
  const resetSource = readFileSync('src/app/api/funnel/reset-test/route.ts', 'utf8');
  assert(!/\.delete\s*\(/.test(resetSource), 'reset never deletes stored data or fields');
  assert(resetSource.indexOf('await resetFunnelTestConversation') < resetSource.indexOf(".collection('escalations')"), 'related cleanup follows committed reset');
  console.log('✓ refused gateway takeover keeps facts; new human gateway owner; locked escalation keeps flags; manager transfer/assign and moderator refusal');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
