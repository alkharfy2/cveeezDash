import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createQaHandlers, QaPostSchema, type QaApiDeps } from '../sanad/qa/api';
import { CORRECTION_CORPUS } from '../sanad/qa/correction-corpus';
import { archiveTaskHash } from '../sanad/qa/archive-privacy';

async function main() {
  const stored = new Map<string, Record<string, unknown>>();
  let role: string | null = null, operatorCalls = 0, archiveCalls = 0, correctionCalls = 0;
  const env = { CRON_SECRET: 'fake-cron-secret-never-production', SANAD_ID_PEPPER: 'fake-pepper-never-production' };
  const deps: QaApiDeps = {
    env,
    operator: async () => { operatorCalls++; return role ? { role } : Response.json({ error: 'unauthorized' }, { status: 401 }); },
    candidates: async () => ['owner-approved-task'],
    correction: async id => { correctionCalls++; return { kind: 'correction', id, pass: true, reasons: [] }; },
    archive: async id => { archiveCalls++; return { result: { kind: 'archive', taskHash: archiveTaskHash(id, env.SANAD_ID_PEPPER),
      error: 'none', sections: {} }, debug: [{ missing: ['Private debug name'], extra: ['private@example.com'] }] }; },
    persist: async (id, doc) => { stored.set(id, doc); },
    readRun: async runId => [...stored.values()].filter(d => d.runId === runId),
  };
  const api = createQaHandlers(deps);
  const get = (auth?: string, query = '') => new Request('http://localhost/api/sanad/qa' + query, { headers: auth ? { Authorization: auth } : {} });
  const post = (body: unknown, auth?: string) => new Request('http://localhost/api/sanad/qa', {
    method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body) });
  assert.equal((await api.GET(get())).status, 401);
  assert.equal((await api.POST(post({ kind: 'archive', ids: ['task'] }))).status, 401);
  role = 'moderator';
  assert.equal((await api.GET(get('Bearer operator'))).status, 403);
  assert.equal((await api.POST(post({ kind: 'archive', ids: ['task'] }, 'Bearer operator'))).status, 403);
  const auth = `Bearer ${env.CRON_SECRET}`, previous = operatorCalls;
  const listed = await api.GET(get(auth));
  assert.equal(listed.status, 200); assert.equal(operatorCalls, previous);
  assert.equal(listed.headers.get('cache-control'), 'no-store, max-age=0');
  const list = await listed.json();
  assert.equal(list.correctionIds.length, CORRECTION_CORPUS.length);
  assert.deepEqual(list.archiveIds, ['owner-approved-task']);
  role = 'admin';
  assert.equal((await api.GET(get('Bearer operator'))).status, 200);
  assert.equal((await api.POST(post({ kind: 'archive', ids: ['task'], debug: true }, 'Bearer operator'))).status, 403);
  assert.equal(archiveCalls, 0);
  const debugResponse = await api.POST(post({ kind: 'archive', ids: ['owner-approved-task'], debug: true }, auth));
  assert.equal(debugResponse.status, 200);
  const debug = await debugResponse.json();
  assert.equal(debug.results[0].debug[0].missing[0], 'Private debug name');
  assert.equal(stored.size, 1);
  const [storedId, storedDoc] = [...stored.entries()][0];
  assert(storedId.startsWith(debug.runId + '_'));
  assert(storedId.endsWith(archiveTaskHash('owner-approved-task', env.SANAD_ID_PEPPER)));
  assert.equal(typeof storedDoc.atMs, 'number');
  assert(!JSON.stringify([...stored]).includes('Private debug name'));
  assert(!JSON.stringify([...stored]).includes('private@example.com'));
  assert(!JSON.stringify([...stored]).includes('owner-approved-task'));
  const readback = await api.GET(get(auth, `?runId=${debug.runId}`));
  assert.equal((await readback.json()).results.length, 1);
  const normal = await api.POST(post({ kind: 'archive', ids: ['task'] }, 'Bearer operator'));
  assert.equal(normal.status, 200); assert(!JSON.stringify(await normal.json()).includes('debug'));
  console.log('✓ QA HTTP auth: anonymous 401, non-admin 403, admin/cron secret allowed, admin debug refused, secret-only debug never persisted; no-store and run readback');

  for (const body of [
    { kind: 'archive', ids: [] }, { kind: 'archive', ids: ['a', 'b', 'c'] },
    { kind: 'archive', ids: ['a', 'a'] }, { kind: 'archive', ids: ['../task'] },
    { kind: 'archive', ids: ['a'.repeat(129)] }, { kind: 'archive', ids: ['a'], debug: 'true' },
    { kind: 'other', ids: ['a'] }, { kind: 'archive', ids: ['a'], surprise: true },
    { kind: 'archive', ids: ['a', 'b'], debug: true }, { kind: 'correction', ids: [CORRECTION_CORPUS[0].id], debug: true },
  ]) {
    assert.equal(QaPostSchema.safeParse(body).success, false);
    assert.equal((await api.POST(post(body, auth))).status, 400);
  }
  assert.equal((await api.POST(post({ kind: 'correction', ids: ['unknown'] }, auth))).status, 400);
  assert.equal((await api.POST(new Request('http://localhost/api/sanad/qa', { method: 'POST',
    headers: { Authorization: auth }, body: ' '.repeat(16 * 1024 + 1) }))).status, 400);
  assert.equal((await api.POST(post({ kind: 'correction', ids: CORRECTION_CORPUS.slice(0, 2).map(c => c.id) }, auth))).status, 200);
  assert.equal(correctionCalls, 2);
  assert.equal((await api.GET(get(auth, '?runId=../unsafe'))).status, 400);
  console.log('✓ QA input caps: 1–2 unique safe ids, strict JSON, 16 KiB streamed body, known corpus ids, single archive debug; two-item correction persisted');

  const failedApi = createQaHandlers({ ...deps, archive: async () => { throw new Error('Private Name private@example.com https://private.example/cv'); } });
  const failed = await failedApi.POST(post({ kind: 'archive', ids: ['private-task'] }, auth));
  const failedText = JSON.stringify(await failed.json());
  for (const word of ['Private Name', 'private@example.com', 'https://private.example/cv', 'private-task']) assert(!failedText.includes(word));
  assert(failedText.includes('archive_failed'));
  console.log('✓ per-item archive exceptions become fixed codes and salted hashes, never raw exception messages or task ids');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
