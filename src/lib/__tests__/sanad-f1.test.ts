import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Stage5Memory } from './sanad-stage5a-memory';
import { initialFunnelState } from '../sanad/funnel/engine';
import { commitTurn } from '../sanad/funnel/store';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { persistHandoffMedia } from '../gateway/handoff-media';
import { recordProtectedInbound } from '../gateway/retention';
import { gatewayLogRef } from '../sanad/gateway/ids';
import { issueConnectLink, OAUTH, retryPendingRevokes } from '../sanad/gmail/oauth';
import type { GmailConfig } from '../sanad/gmail/config';
import { readCustomerKill } from '../sanad/safety/kill';

const source = (file: string) => readFileSync(file, 'utf8');
for (const route of ['waha/send', 'waha/send-media', 'whatsapp/task-send']) {
  const code = source(`src/app/api/${route}/route.ts`);
  const send = code.indexOf('await sendCustomerWaha');
  for (const check of ['checkRevoked:', "'inbox.view'"]) {
    assert(code.indexOf(check) > 0 && code.indexOf(check) < send, route);
  }
}
const panel = source('src/components/whatsapp/chat-panel/sanad-activate.tsx');
assert(!/URLSearchParams.*conversationId/.test(panel));
assert(panel.includes("'X-Sanad-Conversation': key"));
assert.match(source('deploy/vps/Caddyfile'), /@sensitive path .*\/api\/sanad\/gateway\/activate/);

async function main() {
  const key = 'synthetic__private';
  assert(!gatewayLogRef(key).includes('private'));
  assert.equal(gatewayLogRef(key), gatewayLogRef(key));
  for (const file of ['gateway/save', 'gateway/gateway-ai', 'whatsapp/register-sale-core']) {
    assert.doesNotMatch(source(`src/lib/${file}.ts`), /console\..*(?:\$\{conversationId\}|, conversationId,)/);
  }
  const mem = new Stage5Memory();
  const { db } = mem;
  const gateway = { sanad: { owner: 'human', protected: true, convId: 'thread' } };
  mem.seed('gateway_conversations/chat', gateway);
  const path = 'sanad_conversations/thread';
  for (const at of [100, 300, 200]) await db.runTransaction(tx => recordProtectedInbound(db, tx, 'chat', 'line', gateway, at, at));
  const conversation = mem.rows.get(path)!;
  assert.equal(conversation.state.lastGenuineInboundMs, 300);
  const store = memoryBlobStore(), subject = conversation.subjectId;
  const message = { privacy: 'sanad', sanadSubjectId: subject, conversationId: 'chat', timestamp: 300,
    content: { mimeType: 'image/png' }, sanadHandoffMedia: true };
  mem.seed('gateway_messages/file', message);
  const bytes = Uint8Array.of(1);
  assert.equal(await persistHandoffMedia({ db, store }, 'file', async () => {
    mem.seed(path, { ...conversation, subjectId: 'replacement' }); return bytes;
  }), null);
  assert.equal(store.calls.put.length, 0);
  mem.seed(path, conversation);
  for (const change of [
    () => mem.seed('gateway_messages/file', { ...message, content: { purged: true } }),
    () => mem.seed(path, { ...conversation, subjectId: 'replacement' }),
    () => mem.seed('gateway_conversations/chat', { sanad: { ...gateway.sanad, erasureInboundAtMs: 300 } }),
  ]) {
    const racing = { ...store, put: async (...args: Parameters<typeof store.put>) => { await store.put(...args); change(); } };
    assert.equal(await persistHandoffMedia({ db, store: racing }, 'file', async () => bytes), null);
    assert.equal(store.contents.size, 0);
    assert.equal(mem.rows.get('gateway_messages/file')!.sanadFileId, undefined);
    mem.seed(path, conversation); mem.seed('gateway_messages/file', message); mem.seed('gateway_conversations/chat', gateway);
  }
  assert.equal(store.calls.delete.length, 3);
  assert(await persistHandoffMedia({ db, store }, 'file', async () => bytes));

  mem.seed('gateway_conversations/chat', { sanad: { ...gateway.sanad, owner: 'sanad', seq: 1,
    erasureRequestedAtMs: 90, erasureInboundAtMs: 95 } });
  mem.seed(path, { ...conversation, lease: { owner: 'lease', untilMs: 400 } });
  mem.seed('sanad_customer_kills/thread', { killed: true, atMs: 100 });
  const consent = { inboundId: 'input', atMs: 150, version: 'synthetic', reply: '1' };
  await commitTurn(db, { convId: 'thread', owner: 'lease', nowMs: 150, inboundId: 'input',
    state: { ...initialFunnelState({ nowMs: 101 }), consent }, transcript: [], events: [], handoff: null, rotateSubject: false,
    consents: [{ ...consent, kind: 'processing', decision: 'granted' }], replies: [{ kind: 'text', text: 'synthetic' }],
    gateway: { gatewayConversationId: 'chat', session: 'line', workId: null, messageDocId: null, storedFileId: null } });
  assert.equal(mem.rows.get(path)!.state.lastGenuineInboundMs, 300);
  assert.equal(mem.rows.get(path)!.state.freshStartAtMs, 150);
  assert.equal(mem.rows.get('gateway_conversations/chat')!.sanad.freshStartAtMs, 150);
  assert.equal(mem.rows.get('sanad_outbox/thread_input_0')!.status, 'cancelled');
  assert.equal(mem.rows.get('sanad_outbox/thread_input_0')!.reason, 'customer_killed');

  const owner = 'gateway_synthetic';
  const grantPath = OAUTH.tokens + '/' + owner;
  const pending = { status: 'revoke_pending', generation: 1, subjectId: subject };
  const replacement = { ...pending, generation: 2, status: 'connected' };
  mem.seed(grantPath, pending);
  const snap = mem.snap.bind(mem);
  mem.snap = id => {
    const row = snap(id);
    if (id === grantPath) mem.seed(id, replacement);
    return row;
  };
  assert.equal(await retryPendingRevokes(db, { config: {} as GmailConfig, nowMs: 300 }), 0);
  mem.snap = snap;
  assert.deepEqual(mem.rows.get(grantPath), replacement);
  const env = { SANAD_ENABLED: 'true', NODE_ENV: 'test', SANAD_FILE_LINK_KEY: Buffer.alloc(32, 3).toString('base64') };
  mem.seed('sanad_config/runtime', { enabled: true, killed: false });
  mem.seed('sanad_conversations/' + owner, { ...conversation, state: { ...conversation.state, stage: 'active',
    consent, paid: { activationId: 'test' }, applyConsent: { decision: 'granted' } } });
  const issue = () => issueConnectLink(db, owner, { env, nowMs: 300, config: { publicOrigin: 'https://example.invalid' } });
  for (const sub of [{ status: 'ended' }, { endsAtMs: 300 }, { expiredAtMs: 290 }]) {
    mem.seed('sanad_subscriptions/' + owner, { status: 'active', endsAtMs: 500, ...sub });
    assert.equal(await issue(), null);
  }
  mem.seed('sanad_subscriptions/' + owner, { status: 'active', endsAtMs: 500 });
  assert(await issue());
  mem.seed('sanad_customer_kills/thread', { killed: false, atMs: 100, liftedAtMs: 200 });
  for (const time of [90, 150, 200]) assert(await readCustomerKill(mem.db, 'thread', undefined, { createdAtMs: time }));
  assert(!await readCustomerKill(mem.db, 'thread', undefined, { createdAtMs: 201 }));
  mem.seed('sanad_customer_kills/thread', { killed: false, generation: 2, liftedAtMs: 200 });
  assert(await readCustomerKill(db, 'thread', undefined, { createdAtMs: 201, killGeneration: 1 }));
  assert(!await readCustomerKill(db, 'thread', undefined, { createdAtMs: 201, killGeneration: 2 }));
  assert(!await readCustomerKill(mem.db, 'thread'), 'approved mail resumes');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
