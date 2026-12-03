import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createQaHandlers, QaPostSchema, type QaApiDeps } from '../sanad/qa/api';
import { CORRECTION_CORPUS } from '../sanad/qa/correction-corpus';
import { archiveTaskHash } from '../sanad/qa/archive-privacy';
import { generateFuzzCase } from '../sanad/qa/fuzz-generator';

async function main() {
  const stored = new Map<string, Record<string, unknown>>();
  let role: string | null = null, operatorCalls = 0, archiveCalls = 0, correctionCalls = 0;
  const env = { CRON_SECRET: 'fake-cron-secret-never-production', SANAD_ID_PEPPER: 'fake-pepper-never-production' };
  const deps: QaApiDeps = {
    env,
    operator: async () => { operatorCalls++; return role ? { role } : Response.json({ error: 'unauthorized' }, { status: 401 }); },
    candidates: async () => ['owner-approved-task'],
    correction: async id => { correctionCalls++; return { kind: 'correction', id, pass: true, reasons: [] }; },
    archive: async (id, _salt, twin) => { archiveCalls++; return { result: { kind: 'archive', taskHash: archiveTaskHash(id, env.SANAD_ID_PEPPER),
      error: 'none', sections: {} }, debug: [{ missing: ['Private debug name'], extra: ['private@example.com'] }],
      ...(twin ? { twin: { tried: 1, reproduced: true, master: { clauses: [{ text: 'Syntheticartifact' }] },
        pdfBase64: 'synthetic-base64', popplerCalls: [] } } : {}) }; },
    fuzz: async (seed, index) => ({ kind: 'fuzz', seed, index, generatorVersion: 'qa-fuzz-v1', ok: false,
      problemCodes: ['poppler:split_words'], master: generateFuzzCase(seed, index).master,
      variants: [{ name: 'master', ok: false, problemCodes: ['poppler:split_words'], pdfBase64: 'synthetic-fuzz-base64',
        popplerCalls: [{ file: 'pdftotext', args: ['<pdf>'], stdout: 'Syntheticartifact', stderr: '' }] }] }),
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

  assert.equal((await api.POST(post({ kind: 'archive', ids: ['task'], twin: true }, 'Bearer operator'))).status, 403);
  const twin = await api.POST(post({ kind: 'archive', ids: ['task'], twin: true }, auth));
  assert.equal(twin.status, 200);
  const twinBody = await twin.json();
  assert.equal(twinBody.results[0].twin.master.clauses[0].text, 'Syntheticartifact');
  assert(!JSON.stringify(twinBody).includes('Private debug name'));
  assert(!JSON.stringify(twinBody).includes('private@example.com'));
  assert(!JSON.stringify([...stored]).includes('Syntheticartifact'));
  assert(!JSON.stringify([...stored]).includes('synthetic-base64'));
  assert(!JSON.stringify(await (await api.GET(get(auth, `?runId=${twinBody.runId}`))).json()).includes('pdfBase64'));
  const fuzz = await api.POST(post({ kind: 'fuzz', seed: 42, count: 20 }, 'Bearer operator'));
  assert.equal(fuzz.status, 200); assert.equal(fuzz.headers.get('cache-control'), 'no-store, max-age=0');
  const fuzzBody = await fuzz.json();
  assert.equal(fuzzBody.results.length, 20);
  assert.deepEqual(fuzzBody.results.map((r: { index: number }) => r.index), Array.from({ length: 20 }, (_, i) => i));
  assert(fuzzBody.results[0].master); assert(fuzzBody.results[0].variants[0].pdfBase64);
  assert(!JSON.stringify(fuzzBody).includes('Private debug name'));
  for (const row of stored.values()) {
    assert(!JSON.stringify(row).includes('Syntheticartifact'));
    for (const key of ['master', 'pdfBase64', 'popplerCalls', 'selection', 'debug', 'twin']) assert(!JSON.stringify(row).includes(`"${key}":`));
  }
  const fuzzRead = await (await api.GET(get(auth, `?runId=${fuzzBody.runId}`))).json();
  assert.equal(fuzzRead.results.length, 20); assert.equal(fuzzRead.results[0].seed, 42);
  assert(!JSON.stringify(fuzzRead).includes('example.invalid'));
  assert.equal((await api.POST(post({ kind: 'fuzz', seed: -42, count: 1 }, auth))).status, 200);
  role = 'moderator';
  assert.equal((await api.POST(post({ kind: 'fuzz', seed: 42, count: 1 }, 'Bearer operator'))).status, 403);
  role = null;
  assert.equal((await api.POST(post({ kind: 'fuzz', seed: 42, count: 1 }))).status, 401);
  role = 'admin';
  console.log('✓ twins are secret-only, response-only, exclude debug; fuzz allows admin/secret, returns only synthetic artifacts, persists only seed/index/status/codes and reads all 20 summaries');

  for (const body of [
    { kind: 'archive', ids: [] }, { kind: 'archive', ids: ['a', 'b', 'c'] },
    { kind: 'archive', ids: ['a', 'a'] }, { kind: 'archive', ids: ['../task'] },
    { kind: 'archive', ids: ['a'.repeat(129)] }, { kind: 'archive', ids: ['a'], debug: 'true' },
    { kind: 'other', ids: ['a'] }, { kind: 'archive', ids: ['a'], surprise: true },
    { kind: 'archive', ids: ['a', 'b'], debug: true }, { kind: 'correction', ids: [CORRECTION_CORPUS[0].id], debug: true },
    { kind: 'archive', ids: ['a', 'b'], twin: true }, { kind: 'correction', ids: ['a'], twin: true },
    { kind: 'archive', ids: ['a'], twin: 'true' }, { kind: 'archive', ids: ['a'], twin: true, debug: true },
    { kind: 'fuzz', seed: 1, count: 0 }, { kind: 'fuzz', seed: 1, count: 21 },
    { kind: 'fuzz', seed: 1.5, count: 1 }, { kind: 'fuzz', seed: Number.MAX_SAFE_INTEGER + 1, count: 1 },
    { kind: 'fuzz', seed: 1, count: 1.5 }, { kind: 'fuzz', seed: '1', count: 1 },
    { kind: 'fuzz', seed: 1, count: 1, ids: ['a'] }, { kind: 'fuzz', seed: 1, count: 1, twin: true },
    { kind: 'fuzz', seed: 1, count: 1, debug: true },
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
