import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { MASTER_CV_FIXTURES, ARABIC_EVAL_FIXTURES } from '../sanad/cv/fixtures';
import { fixtureMaster, isFixtureMaster } from '../sanad/cv/fixture-master';
import { finishMaster } from '../sanad/cv/master';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { fixtureBrief, exitGatePairs, buildTailorDemo } from '../sanad/cv/tailor-demo';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { runModelLayer, runOrReuseModelLayer } from '../sanad/cv/model-layer';
import { translateMasterClauses } from '../sanad/cv/translate';
import type { SanadLlmProvider } from '../sanad/llm/types';
import type { PdfGateResult } from '../sanad/cv/pdf-gate';

async function main() {
  const db = new Proxy({} as Firestore, { get() { throw new Error('no_db_access_in_demo'); } });
  let calls = 0;
  const provider: SanadLlmProvider = { id: 'training-fake', model: 'offline', trainsOnInputs: true, testOnly: true,
    async structured(req) { calls++; assert.equal(req.dataClass, 'public'); return { json: { summary: null, bullets: [], whyMe: null } }; } };
  for (const fixture of [...MASTER_CV_FIXTURES, ...ARABIC_EVAL_FIXTURES]) assert(isFixtureMaster(fixtureMaster(fixture)));
  const master = fixtureMaster(MASTER_CV_FIXTURES[0]), brief = fixtureBrief(JOB_POST_FIXTURES[0]);
  const original = { master, selection: tailorFromMaster(master, brief, { years: 6 }), brief, lang: 'en' as const };
  assert.equal((await runModelLayer({ db, providers: [provider], dataClass: 'public', modelLayerEnabled: true }, original)).error, undefined);
  assert.equal(calls, 1, 'built-in fictional data may use a training provider');
  assert.equal((await runModelLayer({ db, providers: [provider], dataClass: 'public', modelLayerEnabled: true }, { ...original,
    approvedTranslations: { c1: { sourceClauseId: 'c1', text: 'Customer text must not ride a fixture hash' } } })).error, 'public_master_refused');
  const modified = structuredClone(master); modified.clauses[0].text = 'Customer Example';
  assert.equal(isFixtureMaster(modified), false, 'copied fixture hash cannot admit altered text');
  const customer = finishMaster(modified);
  assert.equal(isFixtureMaster(customer), false, 'valid non-fixture hash is refused');
  const input = { ...original, master: customer, selection: tailorFromMaster(customer, brief, { years: 6 }) };
  assert.equal((await runModelLayer({ db, providers: [provider], dataClass: 'public', modelLayerEnabled: true }, input)).error, 'public_master_refused');
  assert.equal((await runOrReuseModelLayer({ db, providers: [provider], dataClass: 'public', modelLayerEnabled: true }, input)).error, 'public_master_refused');
  assert.deepEqual(await translateMasterClauses({ db, providers: [provider] }, { master: customer, lang: 'ar', dataClass: 'public' }), { ok: false, error: 'public_master_refused' });
  assert.equal(calls, 1, 'all public refusals happen before provider or database access');
  const privateResult = await runModelLayer({ db, providers: [provider], modelLayerEnabled: true }, input);
  assert.equal(privateResult.error, 'no_provider');
  assert.equal(calls, 1, 'customer is the default, and training providers are skipped');
  const pairs = exitGatePairs();
  assert.equal(pairs.length, 10);
  assert.equal(new Set(pairs.map(p => `${p.fixtureId}:${p.postId}`)).size, 10);
  for (const fixture of MASTER_CV_FIXTURES) assert.equal(pairs.filter(p => p.fixtureId === fixture.id).length, 2);
  const gate: PdfGateResult = { ok: true, pages: 1, problems: [], warnings: [], missing: [], extra: [], minFontPt: 11, disagreement: false,
    engines: { pdfjs: { ok: true, pages: 1, problems: [], warnings: [], missing: [], extra: [], minFontPt: 11 },
      poppler: { engine: 'poppler', version: 'test', ok: true, pages: 1, problems: [], missing: [], extra: [] } } };
  let renders = 0;
  const result = await buildTailorDemo({ db, providers: [provider], render: async () => { renders++; return { pdf: Buffer.from('offline pdf'), pages: 1, squeezed: false, overPageLimit: false }; },
    gate: async () => gate }, { fixtureId: 'civil', brief, postText: JOB_POST_FIXTURES[0].description, modelLayer: false, nowMs: 0 });
  assert.equal(renders, 1); assert.equal(calls, 1);
  assert.equal(result.pdfBase64, Buffer.from('offline pdf').toString('base64'));
  assert(result.email && result.kit); assert(result.validation.cv.ok);
  assert(result.email.body.segments.some(s => s.kind === 'answer'));
  assert.equal(result.model.error, 'model_layer_off');
  assert.deepEqual(result.needsAnswer, []);
  console.log('✓ fixture public hash guard, spoof/customer refusal, customer default, 10 ranked pairs and write-free demo composition');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
