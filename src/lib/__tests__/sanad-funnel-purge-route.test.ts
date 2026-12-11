import './sanad-test-guard';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/cron/sanad-purge/route';
import { sanadLog } from '../sanad/redact';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { DailyMemory } from './sanad-daily-memory';
import { runSanadPurge, RETENTION_DAYS } from '../sanad/funnel/purge';
import { initialFunnelState } from '../sanad/funnel/engine';
import { newSubjectId } from '../sanad/funnel/ids';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { OAUTH } from '../sanad/gmail/oauth';
import { readGmailConfig } from '../sanad/gmail/config';
import { sealSecret, tokenAad } from '../sanad/gmail/token-crypto';
import { fakeKek, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from './sanad-gmail-fixtures';

// Add deletion/batch operations to the existing detached-snapshot fake. These fixtures fit one page;
// cursor scans only revisit collections after their matching documents have been deleted.
function deletionMemory() {
  const memory = new DailyMemory(), doc = memory.doc.bind(memory), collection = memory.collection.bind(memory);
  memory.doc = path => ({ ...doc(path), collection: (name: string) => memory.collection(`${path}/${name}`),
    delete: async () => { memory.docs.delete(path); } });
  const wrap = (query: ReturnType<DailyMemory['collection']>): typeof query => new Proxy(query, {
    get(target, key) {
      if (key === 'startAfter') return () => wrap(target);
      const value = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = Reflect.apply(value, target, args);
        return ['where', 'limit', 'orderBy'].includes(String(key)) ? wrap(result as typeof query) : result;
      };
    },
  });
  memory.collection = path => wrap(collection(path));
  Object.assign(memory, { batch: () => {
    const writes: (() => void)[] = [];
    return { delete: (ref: { path: string }) => writes.push(() => { memory.docs.delete(ref.path); }),
      update: (ref: { path: string }, data: Record<string, unknown>) => writes.push(() => memory.write(ref.path, data, true)),
      commit: async () => { writes.forEach(write => write()); } };
  } });
  return memory;
}

async function legacyRetention() {
  const memory = deletionMemory(), nowMs = Date.parse('2026-12-11T12:00:00Z');
  const convId = 'sim_stage4legacy', subjectId = newSubjectId();
  const state = initialFunnelState({ nowMs });
  state.lastGenuineInboundMs = nowMs - (RETENTION_DAYS + 2) * 86_400_000;
  memory.seed(`sanad_conversations/${convId}`, { transport: 'sim', subjectId, numberHash: 'legacy-number',
    revokedSubjects: [], state, lease: null, seq: 0, createdAtMs: 0, updatedAtMs: 0 }); // No purge field.
  memory.seed('sanad_tailored/legacy', { convId, subjectId, applicationText: 'private legacy application' });
  const summary = await runSanadPurge({ db: memory.db, blobStore: memoryBlobStore() }, nowMs);
  assert.equal(summary.errors, 0);
  assert.equal(summary.retention, 1, 'cron must process an aged conversation with an absent purge field');
  assert(!memory.docs.has('sanad_tailored/legacy'));
  assert.equal(memory.docs.get(`sanad_conversations/${convId}`)?.purgedAtMs, nowMs);
  console.log('✓ retention cron purges legacy conversations whose purge field is absent');
}

async function completeSimulatorReset() {
  const memory = deletionMemory(), convId = 'sim_stage4reset', subjectId = newSubjectId(), retiredSubject = newSubjectId();
  const conversationPath = `sanad_conversations/${convId}`;
  memory.seed(conversationPath, { transport: 'sim', subjectId, revokedSubjects: [retiredSubject], numberHash: 'reset-number',
    state: initialFunnelState({ nowMs: Date.now() }), lease: null, purge: null, seq: 0 });
  // Explicit inventory: this regression must catch omissions even if the shared production list changes.
  const collections = ['sanad_tailored', 'sanad_digests', 'sanad_summaries', 'sanad_digest_builds', 'sanad_bounce_reports',
    'sanad_status_links', 'sanad_master_reminders', 'sanad_master_reminder_versions', 'sanad_digest_delay_notices'];
  for (const collection of collections) {
    memory.seed(`${collection}/current`, { convId, subjectId, text: 'private current application' });
    memory.seed(`${collection}/retired`, { convId, subjectId: retiredSubject, text: 'private retired application' });
    memory.seed(`${collection}/other`, { convId: 'another-conversation', subjectId, text: 'keep' });
  }
  memory.seed(`sanad_status_link_heads/${convId}`, { linkId: 'old-link' });
  memory.seed('sanad_outbox/entry', { convId, createdAtMs: 0, text: 'private outbox' });
  memory.seed('sanad_outbox_acks/ack', { entryId: 'entry' });
  memory.seed('sanad_outbox/other', { convId: 'another-conversation' });
  const kek = fakeKek(); let revocations = 0;
  const config = readGmailConfig({ SANAD_GOOGLE_CLIENT_ID: FAKE_CLIENT_ID, SANAD_GOOGLE_CLIENT_SECRET: FAKE_CLIENT_SECRET },
    { kek, fetchImpl: (async (url, init) => {
      assert.equal(String(url), 'https://oauth2.googleapis.com/revoke');
      assert.equal(new URLSearchParams(String(init?.body)).get('token'), 'synthetic-refresh-token');
      assert(memory.docs.has(conversationPath), 'Gmail must be revoked before deleting the discovery document');
      revocations++; return new Response('', { status: 200 });
    }) as typeof fetch });
  assert(config);
  memory.seed(`${OAUTH.tokens}/${convId}`, { ownerId: convId, kind: 'customer', subjectId: retiredSubject,
    status: 'connected', generation: 1, email: 'synthetic@example.test', subHash: 'synthetic-google-account',
    sealed: await sealSecret(kek, 'synthetic-refresh-token', tokenAad('gmail_refresh', convId)) });
  // Supply an in-memory config to the production helper; every other runner dependency is real.
  const filename = resolve('src/lib/sanad/funnel/runner.ts'), actualRequire = createRequire(filename);
  const runner = {} as Pick<typeof import('../sanad/funnel/runner'), 'resetSimConversation'>;
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, { exports: runner, Date, process, require: (id: string) =>
    id === '../gmail/config' ? { readGmailConfig: () => config } : actualRequire(id) });
  await runner.resetSimConversation(memory.db, memoryBlobStore(), convId);
  for (const collection of collections) {
    assert(!memory.docs.has(`${collection}/current`), `${collection}: current private data removed`);
    assert(!memory.docs.has(`${collection}/retired`), `${collection}: retired private data removed`);
    assert(memory.docs.has(`${collection}/other`), `${collection}: unrelated conversation preserved`);
  }
  for (const path of [conversationPath, `sanad_status_link_heads/${convId}`, 'sanad_outbox/entry', 'sanad_outbox_acks/ack']) {
    assert(!memory.docs.has(path), `${path}: reset cleanup`);
  }
  assert(memory.docs.has('sanad_outbox/other'));
  assert.equal(revocations, 1);
  const token = memory.docs.get(`${OAUTH.tokens}/${convId}`)!;
  assert.equal(token.status, 'revoked'); assert.equal(token.sealed, null); assert.equal(token.email, null);
  console.log('✓ simulator reset removes the purge inventory and outbox indexes and revokes retired-subject Gmail');
}

async function main(): Promise<void> {
  await legacyRetention();
  await completeSimulatorReset();
  const keys = ['CRON_SECRET', 'SANAD_ENABLED', 'SANAD_KILL', 'SANAD_R2_BUCKET'] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const request = (token?: string) => new NextRequest('http://localhost/api/cron/sanad-purge', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  try {
    process.env.CRON_SECRET = 'purge-test-secret';
    // The storage gate prevents every real-service call while proving the disabled/kill gate is gone.
    process.env.SANAD_R2_BUCKET = '';
    for (const [enabled, killed] of [['false', 'false'], ['true', 'true']] as const) {
      process.env.SANAD_ENABLED = enabled; process.env.SANAD_KILL = killed;
      for (const token of [undefined, 'wrong']) assert.equal((await GET(request(token))).status, 401);
      const response = await GET(request('purge-test-secret'));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, skipped: 'storage_unconfigured' });
    }
    delete process.env.CRON_SECRET;
    assert.equal((await GET(request('purge-test-secret'))).status, 401);
    sanadLog.info('test', 'F12 purge authentication and storage gate survive disabled and killed runtime switches');
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
}
main().catch(error => { sanadLog.error('test', 'Purge route regression failed', error); process.exitCode = 1; });
