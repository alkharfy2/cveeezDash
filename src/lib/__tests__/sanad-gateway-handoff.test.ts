import './sanad-test-guard';
import assert from 'node:assert/strict';
import { decideHandoffRoute, SANAD_HANDOFF_SYNTHETIC_INBOUND } from '../sanad/gateway/handoff';
import { isSanadExcluded } from '../sanad/gateway/ownership';
import { filterGatewayHistoryMessages, isSanadAiBlocked } from '../sanad/gateway/privacy';
import { notForAi } from '../whatsapp/ai-stage-decide';
import { createMcpVisibilityChecker } from '../mcp/sanad-policy';
import type { Firestore } from 'firebase-admin/firestore';
import { docToJson } from '../mcp/serialize';
import { evaluateConversationReviews } from '../server/conversation-review-worker';
import { flattenTranscript, mediaFromMessages } from '../cv-harvest/sources';

async function main() {
  const cv = ['cv_request', 'both', 'no_cv', 'price_cv', 'mixed'];
  assert.deepEqual(Object.keys(SANAD_HANDOFF_SYNTHETIC_INBOUND).sort(), [...cv].sort());
  for (const reason of [...cv, 'subscribe', 'price', 'payment', 'paywall_media', 'unknown']) {
    for (const aiWindow of [false, true]) for (const priority of ['normal', 'high'] as const) {
      assert.equal(decideHandoffRoute({ reason, priority, moderatorActive: true, aiWindow }), 'moderator');
      assert.equal(decideHandoffRoute({ reason, priority, moderatorActive: false, aiWindow }),
        priority === 'normal' && aiWindow && cv.includes(reason) ? 'sales_ai' : 'queue');
    }
  }
  for (const line of Object.values(SANAD_HANDOFF_SYNTHETIC_INBOUND)) assert.ok(line.length > 5 && /[\u0600-\u06ff]/.test(line));
  for (const reason of ['toString', '__proto__']) assert.equal(decideHandoffRoute({ reason, priority: 'normal', moderatorActive: false, aiWindow: true }), 'queue');

  const messages = [
    { id: 'public', content: { text: 'بكام السي في؟' } },
    { id: 'private-in', privacy: 'sanad', content: { text: 'PRIVATE-CV' } },
    { id: 'private-out', privacy: 'sanad', content: { caption: 'PRIVATE-PREVIEW' } },
    { id: 'legacy', privacy: undefined, content: { text: '250 جنيه' } },
  ];
  assert.deepEqual(filterGatewayHistoryMessages(messages).map(m => m.id), ['public', 'legacy']);
  assert.equal(messages.length, 4, 'filter does not mutate the source');
  for (const conv of [undefined, null, {}, { sanad: {} }, { sanad: { owner: 'human', stopped: false, protected: true } }]) assert.equal(isSanadExcluded(conv), false);
  for (const sanad of [{ owner: 'sanad' }, { owner: 'human', stopped: true }, { stopped: true }]) assert.equal(isSanadExcluded({ sanad }), true);
  assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', handoff: { priority: 'high' } } }), true);
  assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', protected: true } }), false);
  // Dec-4 E2E: a paywall customer handed over for payment asked «الاشتراك هيتفعل امتى؟» and the sales AI
  // drafted «الخدمة دي مش متوفرة». Sanad matters past routing stay with humans, even after the handoff clears.
  for (const reason of ['payment', 'paywall_media', 'edit_rounds', 'preview_failed', 'unclassified', 'toString', '__proto__'])
    assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', stage: 'paywall', handoff: { priority: 'normal', reason } } }), true, reason);
  assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', stage: 'active', handoff: null } }), true);
  for (const reason of cv) {
    assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', stage: 'routing', handoff: { priority: 'normal', reason } } }), false, reason);
    assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', stage: 'card', handoff: { priority: 'normal', reason } } }), false, reason);
  }
  assert.equal(isSanadAiBlocked({ sanad: { owner: 'human', stage: 'routing', handoff: { priority: 'normal', reason: 'unclassified' } } }), false);
  assert.equal(notForAi({ sanad: { owner: 'sanad' } }, Date.now()), 'sanad');

  const snap = (path: string, data: Record<string, unknown>) => ({ id: path.split('/').at(-1)!, ref: { path }, data: () => data }) as unknown as FirebaseFirestore.DocumentSnapshot;
  assert.equal(docToJson(snap('gateway_messages/private', messages[1])).content, undefined);
  assert.equal(docToJson(snap('gateway_conversations/c/notes/sanad_h', { text: 'PRIVATE-NOTE' })).text, undefined);
  const publicSnap = snap('gateway_messages/public', { ...messages[0], conversationId: 'public-thread' });
  assert.equal(docToJson(publicSnap).content, undefined, 'untagged messages require a verified parent');
  const db = { doc: (path: string) => {
    assert.equal(path, 'gateway_conversations/public-thread');
    return { get: async () => ({ data: () => ({}) }) };
  } } as unknown as Firestore;
  assert.equal(await createMcpVisibilityChecker(db)(publicSnap), true);
  assert.deepEqual(docToJson(publicSnap).content, messages[0].content);
  assert.equal(docToJson(snap('gateway_conversations/c', { sanad: { owner: 'human', protected: true }, lastMessage: 'PRIVATE' })).lastMessage, '[sanad private preview]');
  assert.equal(flattenTranscript(messages), 'الموظف: بكام السي في؟\nالموظف: 250 جنيه');
  assert.deepEqual(mediaFromMessages([{ privacy: 'sanad', direction: 'inbound', type: 'document', content: { mediaUrl: 'http://127.0.0.1/private.pdf' } }], []), []);
  let calls = 0;
  await evaluateConversationReviews({ channel: 'gateway', conversationId: 'test', conversation: {},
    messages: [{ id: 'secret', privacy: 'sanad', direction: 'inbound', content: { text: 'PRIVATE' } }], staff: new Map(),
    weights: {} as never, now: Date.now(), serviceContext: '', score: async () => { calls++; throw new Error('unexpected model'); } });
  assert.equal(calls, 0, 'private-only quality evidence never reaches a model');
  console.log('✓ Sanad handoff decision matrix, synthetic lines, privacy and campaign suppression');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
