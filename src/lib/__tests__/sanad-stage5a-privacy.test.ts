import './sanad-test-guard';
import assert from 'node:assert/strict';
import { Stage5Memory } from './sanad-stage5a-memory';
import { gatewayMessageIsPrivate, SANAD_PRIVATE_PREVIEW } from '../gateway/privacy';
import { backfillSanadPrivacy, protectionStart } from '../gateway/privacy-backfill';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { storeHandoffBytes, issueHandoffLink, serveHandoffFile } from '../gateway/handoff-media';
import { handleSanadFileRequest } from '../sanad/storage/serve';
import { createMcpVisibilityChecker } from '../mcp/sanad-policy';
import { docToJson } from '../mcp/serialize';
import { runSanadPurge } from '../sanad/funnel/purge';

async function main() {
  const mem = new Stage5Memory(), store = memoryBlobStore(), deps = { db: mem.db, store };
  const parent = { brandId: 'cveeez', assignedModerator: 'owner', needsCoverage: false, coveredBy: [],
    sanad: { protected: true, owner: 'human', convId: 'funnel', protectionStartedAtMs: 100 }, lastMessage: 'synthetic-private' };
  mem.seed('gateway_conversations/thread', parent);
  mem.seed('sanad_conversations/funnel', { subjectId: 'synthetic_subject', gateway: { conversationId: 'thread' }, createdAtMs: 101, state: { startedAtMs: 101 } });
  const message = { conversationId: 'thread', timestamp: 110, type: 'image', content: { text: 'synthetic-private' } };
  mem.seed('gateway_messages/untagged', message);
  assert.equal(await gatewayMessageIsPrivate(mem.db, message), true);
  assert.equal(await gatewayMessageIsPrivate(mem.db, { conversationId: 'missing' }), true);
  const snap = mem.snap('gateway_messages/untagged') as unknown as FirebaseFirestore.DocumentSnapshot;
  assert.equal(await createMcpVisibilityChecker(mem.db)(snap), false);
  assert.equal(docToJson(snap)._redacted, true, 'serialization is fail closed without verified parent');
  mem.seed('gateway_conversations/public', {});
  mem.seed('gateway_messages/public', { conversationId: 'public', content: { text: 'public' } });
  const publicSnap = mem.snap('gateway_messages/public') as unknown as FirebaseFirestore.DocumentSnapshot;
  assert.equal(await createMcpVisibilityChecker(mem.db)(publicSnap), true);
  assert.deepEqual(docToJson(publicSnap).content, { text: 'public' });
  mem.failures.add('gateway_conversations/public');
  assert.equal(await createMcpVisibilityChecker(mem.db)(publicSnap), false); mem.failures.clear();

  const fileId = await storeHandoffBytes(deps, 'thread', Uint8Array.from([1, 2, 3]), 'image/png');
  assert.equal(store.calls.put.length, 1);
  assert.equal(mem.rows.get(`sanad_files/${fileId}`)!.kind, 'handoff');
  assert.equal(mem.rows.get(`sanad_files/${fileId}`)!.handoffConversationId, 'thread');
  assert(!JSON.stringify(mem.rows.get(`sanad_files/${fileId}`)).includes('https://'));
  mem.seed('gateway_messages/receipt', { conversationId: 'thread', privacy: 'sanad', sanadHandoffMedia: true, sanadFileId: fileId });
  const owner = { uid: 'owner', role: 'moderator', name: 'owner' }, other = { uid: 'other', role: 'moderator', name: 'other' };
  const env = { SANAD_FILE_LINK_KEY: Buffer.alloc(32, 7).toString('base64') };
  const url = await issueHandoffLink(deps, 'receipt', owner, env, 1000); assert(url);
  const token = new URL(url!, 'https://example.invalid').searchParams.get('token')!;
  assert.equal(await issueHandoffLink(deps, 'receipt', other, env, 1000), null);
  assert.equal(await serveHandoffFile(deps, token, other, env, 2000), null);
  const revoked = { ...owner, access: { role: owner.role, revokes: ['inbox.view'] } };
  assert.equal(await issueHandoffLink(deps, 'receipt', revoked, env, 1000), null);
  assert.equal(await serveHandoffFile(deps, token, revoked, env, 2000), null);
  const result = await serveHandoffFile(deps, token, owner, env, 2000);
  assert.equal(result?.status, 200); assert.deepEqual(result?.body, Uint8Array.from([1, 2, 3]));
  assert.match(result!.headers['Cache-Control'], /no-store/);
  assert.equal(await serveHandoffFile(deps, token, owner, env, 62_000), null);
  assert.equal((await handleSanadFileRequest(token, { ...deps, runtime: { enabled: true }, env, nowMs: 2000 })).status, 404,
    'generic signed-file route cannot bypass staff authorization');
  parent.sanad.owner = 'sanad';
  assert.equal(await serveHandoffFile(deps, token, owner, env, 2000), null); parent.sanad.owner = 'human';
  assert.equal([...mem.rows].filter(([p]) => p.startsWith('sanad_file_access/')).length, 2, 'issuance and successful read are audited');
  mem.seed('sanad_file_subjects/synthetic_subject', { revoked: true });
  assert.equal((await serveHandoffFile(deps, token, owner, env, 2000))?.status, 404);

  mem.seed('gateway_messages/sales_era', { conversationId: 'thread', timestamp: 99, mediaPending: true, content: { mediaUrl: 'old-public' } });
  mem.seed('gateway_messages/new_media', { conversationId: 'thread', timestamp: 100, mediaPending: true });
  const before = mem.writes;
  const dry = await backfillSanadPrivacy(mem.db);
  assert.equal(mem.writes, before); assert.equal(dry.tags, 2); assert.equal(dry.pendingRemoved, 1);
  const applied = await backfillSanadPrivacy(mem.db, true); assert.equal(applied.tags, 2);
  assert.equal(mem.rows.get('gateway_messages/new_media')!.privacy, 'sanad');
  assert.equal(mem.rows.get('gateway_messages/new_media')!.mediaPending, undefined);
  assert.equal(mem.rows.get('gateway_messages/sales_era')!.privacy, undefined);
  assert.equal(mem.rows.get('gateway_messages/sales_era')!.content.mediaUrl, 'old-public');
  assert.equal(mem.rows.get('gateway_conversations/thread')!.lastMessage, SANAD_PRIVATE_PREVIEW);
  const again = await backfillSanadPrivacy(mem.db, true); assert.equal(again.writes, 0);
  assert.equal(protectionStart({ sanad: { owner: 'human', sinceMs: 900 } }), null, 'moving ownership clock is not protection evidence');
  assert.equal(protectionStart({}, { state: { startedAtMs: 100 } }), 100);
  // Audit metadata has its own retention deadline and bounded backlog, independent of any customer.
  const audits = new Stage5Memory(), auditNow = 100 * 86_400_000, cutoff = auditNow - 30 * 86_400_000;
  for (const collection of ['sanad_file_access', 'sanad_review_accesses']) {
    for (let i = 0; i < 1001; i++) audits.seed(`${collection}/old_${i}`, { atMs: cutoff - 1 });
    audits.seed(`${collection}/boundary`, { atMs: cutoff });
    audits.seed(`${collection}/recent`, { atMs: auditNow });
  }
  const purgeDeps = { db: audits.db, blobStore: memoryBlobStore() };
  const expired = await runSanadPurge(purgeDeps, auditNow, { deadlineMs: Date.now() - 1 });
  assert.equal(expired.fileAccessesCleaned, 0); assert.equal(expired.reviewAccessesCleaned, 0);
  const firstPurge = await runSanadPurge(purgeDeps, auditNow);
  assert.equal(firstPurge.errors, 0); assert.equal(firstPurge.fileAccessesCleaned, 1000); assert.equal(firstPurge.reviewAccessesCleaned, 1000);
  const nextPurge = await runSanadPurge(purgeDeps, auditNow);
  assert.equal(nextPurge.fileAccessesCleaned, 1); assert.equal(nextPurge.reviewAccessesCleaned, 1);
  for (const collection of ['sanad_file_access', 'sanad_review_accesses']) {
    assert.deepEqual([...audits.rows.keys()].filter(p => p.startsWith(`${collection}/`)).sort(),
      [`${collection}/boundary`, `${collection}/recent`]);
  }
  console.log('PASS stage5a access audit retention: 30-day boundary, bounded backlog and deadline');
  console.log('PASS stage5a privacy: parent refusal, private handoff, authorized/revoked links, masked previews and dry/apply/idempotent backfill');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
