import assert from 'node:assert/strict';
import { canAiAutoReply, type AiReplyDependencies } from '../whatsapp/ai-policy-gate';
import { saveGatewayOutboundMessage } from '../gateway/save';
import type { Firestore } from 'firebase-admin/firestore';
let assignmentResult = { changed: false, reason: 'no_eligible_moderator' };
let assignments: Record<string, unknown>[] = [];
let data: Record<string, unknown> = { assignedModerator: 'AI', assignedToAi: true };
let patches: Record<string, unknown>[] = [];
let messageSaved = false;
let failAssignment = false;
const ref = { id: 'c' };
const db = {
  collection: () => ({ doc: () => ref }),
  runTransaction: async (body: (tx: unknown) => Promise<unknown>) => body({
    get: async () => ({ exists: true, data: () => data }),
    update: (_ref: unknown, patch: Record<string, unknown>) => { patches.push(patch); },
    set: (_ref: unknown, patch: Record<string, unknown>) => {
      if (patch.direction === 'outbound') messageSaved = true;
      else patches.push(patch);
    },
  }),
};
const deps: AiReplyDependencies = {
  getAdminDb: () => db as unknown as Firestore,
  canAiTakeOver: async () => ({ ok: false, reason: 'human_active' }),
  assignConversation: async (_db, params) => {
    assignments.push({ ...params });
    if (failAssignment) throw new Error('assignment unavailable');
    return assignmentResult;
  },
};
async function main() {
  process.env.AI_GATE_MODE = 'enforce';
  const params = { lineId: 'cveeez' as const, conversationId: 'c', conversation: data, nowMs: Date.now() };
  assert.equal((await canAiAutoReply(params, deps)).allowed, false);
  assert.equal(assignments[0].to, 'AUTO');
  assert.equal(assignments[0].reason, 'ai_handback');
  assert.equal(patches[0].needsCoverage, true);
  assert(patches[0].coverageSince);
  await canAiAutoReply(params, deps);
  assert.equal(assignments.length, 1, 'one handback per message snapshot');
  data = { assignedModerator: 'human', assignedToAi: false };
  await canAiAutoReply({ ...params, conversation: data }, deps);
  assert.equal(assignments.length, 1, 'human-held threads are untouched');
  assignmentResult = { changed: true, reason: 'ai_handback' };
  patches = [];
  data = { assignedModerator: 'AI' };
  await canAiAutoReply({ ...params, conversation: data }, deps);
  assert.equal(patches.length, 1, 'successful human assignment clears coverage in its transaction');
  assert.equal(patches[0].needsCoverage, false);
  failAssignment = true;
  const log = console.error;
  let logged = false;
  console.error = () => { logged = true; };
  assert.equal((await canAiAutoReply({ ...params, conversation: { assignedToAi: true } }, deps)).allowed, false);
  console.error = log;
  assert(logged, 'errors are logged without throwing');
  failAssignment = false;
  assignmentResult = { changed: false, reason: 'brand_access_denied' };
  data = { needsCoverage: true };
  patches = [];
  await saveGatewayOutboundMessage({ session: 's', customerPhone: '201000000000', providerMessageId: 'm', conversationId: 'c', brandId: 'cveeez', text: 'kept', sentBy: 'human', sentByName: 'Human' }, { db: deps.getAdminDb(), assignConversation: deps.assignConversation, supersedeGatewaySuggestions: async () => undefined });
  assert.equal(assignments.at(-1)?.to, 'human', 'human reply attempts ownership takeover');
  assert(messageSaved);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].lastMessage, 'kept');
  assert.equal(patches[0].needsCoverage, false);
  assert(patches[0].firstModeratorReplyAt);
  assert(patches[0].messageCount);
  assert(!Object.hasOwn(patches[0], 'assignedModerator'));
  console.log('✓ blocked AI handback, once per message, coverage fallback, errors and refused gateway takeover preserves all message facts');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
