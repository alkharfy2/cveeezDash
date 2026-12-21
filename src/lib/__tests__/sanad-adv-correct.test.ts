import './sanad-test-guard';
import assert from 'node:assert/strict';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import type { CorrectionOp } from '../sanad/cv/correct-ops';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { validateMaster } from '../sanad/cv/master';
import type { MasterCv } from '../sanad/cv/types';
import { SYNTHETIC_CVS, startingMaster } from '../sanad/qa/correction-corpus';
import { fakeProvider, NO_ANSWER } from '../sanad/llm/fake';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import { step } from '../sanad/funnel/engine';
import { correctionServices, inbound, reviewState } from './sanad-correction-production-helpers';
import recordings from './fixtures/sanad-correction-production-ops.json';

/** Invariant inventory (all data below is synthetic):
 * DECISIONS #37: copy customer wording; show a revised PDF for approval.
 * correct-master v5: only requested fields/items; no substituted missing item;
 *   existing ids/kinds, <=20 operations, customer-data-only providers.
 * correct-ops: owning-item binding, same-list `after`, cascaded required-name
 *   deletion, atomic rejection on a detached master, no placeholder facts.
 * correction-values + correction-language tests: prose keeps its slot language;
 *   literal Latin tools are allowed in Arabic CVs, with fixed conversions only.
 * structure/master tests: references, kinds, stable ids/dates, immutable inputs.
 * engine/copy + production replay tests: intent-only -> guide, substantive edit
 *   -> correctMaster, re-ask first, successful edits -> PDF + fresh approval.
 * Each ADV case asserts desired behavior and deliberately fails on current code.
 */

const tests: { name: string; run: () => Promise<void> }[] = [];
const test = (name: string, run: () => Promise<void>) => tests.push({ name, run });
const textAt = (master: MasterCv, id: string) => master.clauses.find(c => c.id === id)!.text;
async function correct(master: MasterCv, ops: CorrectionOp[], text: string) {
  const before = structuredClone(master), provider = fakeProvider({ ops });
  const result = await applyMasterCorrection({ providers: [provider], readFile: async () => null }, master, text, { dataClass: 'customer' });
  assert.deepEqual(master, before, 'attack must not mutate the input');
  assert.equal(provider.calls.length, 1, 'execute the real correction boundary');
  if (result.ok) assert.deepEqual(validateMaster(result.master), [], 'accepted hostile result is structurally valid');
  return result;
}
function twoJobs(sharedTitle = false, sharedBullet = false): MasterCv {
  const raw = structuredClone(SYNTHETIC_CVS.engineer.raw);
  raw.experiences.push({ title: sharedTitle ? 'Software Engineer' : 'Support Engineer', company: 'Other Labs',
    location: 'Giza', dates: '2018 - 2020', bullets: [sharedBullet ? 'Built internal dashboards.' : 'Supported client installations.'] });
  const extra = raw.experiences[1];
  const source = [SYNTHETIC_CVS.engineer.text, extra.title, extra.company, extra.location, extra.dates, ...extra.bullets].join('\n');
  const built = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'adv-synthetic' }, source, true);
  assert(built.ok); assert.deepEqual(validateMaster(built.master), []);
  assert.equal(built.master.reviewRequired, false, 'seed consists of verified synthetic facts');
  return built.master;
}

test('ADV-correct-1: additions bind to the named owning item — Paper Labs duty added to Other Labs', async () => {
  const master = twoJobs();
  const result = await correct(master, [{ op: 'add', section: 'experiences.x2.bullets', kind: 'exp_bullet', text: 'Built billing APIs.' }],
    'Add a duty to Paper Labs only: Built billing APIs.');
  assert(!result.ok, 'wrong owner accepted: Built billing APIs. was appended to Other Labs');
});

test('ADV-correct-2: a shared title cannot override an explicit company selector — delete Software Engineer at Paper Labs only', async () => {
  const master = twoJobs(true);
  const result = await correct(master, [{ op: 'delete', clauseId: master.sections.experiences[1].title }],
    'Delete Software Engineer at Paper Labs only');
  assert(!result.ok, 'wrong owner accepted: the entire Other Labs job and its children were deleted');
});

test('ADV-correct-3: explicit local edits preserve other jobs — replace repeated duty at Paper Labs only', async () => {
  const master = twoJobs(false, true), otherBullet = master.sections.experiences[1].bullets[0];
  const result = await correct(master, [{ op: 'replace', clauseId: master.sections.experiences[0].bullets[0], text: 'Built billing APIs.' }],
    'At Paper Labs only, replace Built internal dashboards. with Built billing APIs. Leave Other Labs unchanged.');
  assert(result.ok);
  assert.equal(textAt(result.master, otherBullet), textAt(master, otherBullet), 'propagation rewrote the unrelated Other Labs duty');
});

test('ADV-correct-4: duplicate model operations cannot duplicate a customer fact — recorded experience ops returned twice', async () => {
  const master = startingMaster('engineer');
  const record = recordings.find(r => r.id === 'engineer-experience')!;
  const ops = structuredClone(record.ops[0]) as CorrectionOp[];
  // Safety controls: wrong ids/kinds, operations on deleted children, and huge
  // model responses are rejected. The duplicate attack stays within the 20 cap.
  const role = master.sections.experiences[0];
  const invalid: CorrectionOp[][] = [
    [{ op: 'replace', clauseId: 'c99999', text: 'Senior Developer' }],
    [{ op: 'add', section: 'skills', kind: 'exp_title', text: 'Senior Developer' }],
    [{ op: 'delete', clauseId: role.title }, { op: 'replace', clauseId: role.bullets[0], text: 'Built billing APIs.' }],
    Array.from({ length: 200 }, () => ({ op: 'add' as const, section: 'skills', kind: 'skill' as const, text: 'Docker' })),
  ];
  for (const hostile of invalid) {
    const result = await correct(master, hostile, 'Delete Software Engineer at Paper Labs. Add skill: Docker. Senior Developer. Built billing APIs.');
    assert(!result.ok, 'safety control must reject');
  }
  const result = await correct(master, [...ops, ...ops],
    'Add experience: Senior Developer, Imaginary Systems, Cairo, 2024 - 2025. Built billing APIs.');
  assert(result.ok);
  const added = result.master.sections.experiences.filter(x => textAt(result.master, x.company!) === 'Imaginary Systems');
  assert.equal(added.length, 1, 'one customer experience became two complete jobs');
});

test('ADV-correct-5: calendar values cannot become job titles through add — add 2026 as a Paper Labs date', async () => {
  const master = startingMaster('engineer');
  const result = await correct(master, [{ op: 'add', section: 'experiences', kind: 'exp_title', text: '2026' }],
    'Add 2026 to the dates for Paper Labs');
  assert(!result.ok, 'add bypassed the calendar/kind guard and created a job titled 2026');
});

test('ADV-correct-6: translate an Arabic duty once, preserving SQL, and ask on translator failure', async () => {
  const master = startingMaster('engineer'), id = master.sections.experiences[0].bullets[0];
  const before = structuredClone(master), text = 'إعداد التقارير باستخدام SQL';
  for (const translation of ['Prepared reports using SQL', null]) {
    const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
      if (req.label === 'sanad.master-correct') return { ops: [{ op: 'replace', clauseId: id, text }] };
      return syntheticFidelityVerdicts(req) ?? (translation ? { clauses: [{ clauseId: id, text: translation }] } : NO_ANSWER);
    });
    const result = await applyMasterCorrection({ providers: [provider], readFile: async () => null }, master,
      `Change Paper Labs duty to: ${text}`, { dataClass: 'customer' });
    assert.deepEqual(master, before);
    assert(result.ok);
    assert.deepEqual(validateMaster(result.master), []);
    assert.equal(provider.calls.filter(c => c.label === 'sanad.master-correct').length, 1);
    const translator = provider.calls.filter(c => c.label === 'sanad.cv-translate');
    assert.equal(translator.length, 1);
    assert.deepEqual(JSON.parse(translator[0].user), { lang: 'en', clauses: [{ clauseId: id, kind: 'exp_bullet', text }] });
    if (translation) {
      assert.equal(textAt(result.master, id), 'Prepared reports using SQL');
      assert.equal(result.translated, 1);
      assert.equal(result.languageAsk, undefined);
    } else {
      assert.deepEqual(result.master, before);
      assert(result.languageAsk?.includes('بالإنجليزي'));
    }
  }
});

test('ADV-correct-7: a complete active-stage correction is consumed once — غير التليفون إلى 01000000909', async () => {
  const state = reviewState(); state.stage = 'active'; state.master!.status = 'approved';
  const calls: string[] = [];
  const turn = await step(state, inbound('غير التليفون إلى 01000000909'), correctionServices(async ({ text }) => {
    calls.push(text);
    return { ok: true, version: 2, hash: 'synthetic-new-hash', document: { fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } };
  }));
  assert.deepEqual(calls, ['غير التليفون إلى 01000000909'], `complete correction was discarded; replies=${JSON.stringify(turn.replies)}`);
  assert(turn.replies.some(r => r.kind === 'document'));
});

test('ADV-correct-8: the skill guide accepts a literal Latin tool reply — ضيف مهارة then Docker', async () => {
  let calls = 0;
  const services = correctionServices(async () => {
    calls++;
    return { ok: true, version: 2, hash: 'synthetic-new-hash', document: { fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } };
  });
  const guide = await step(reviewState(), inbound('ضيف مهارة'), services);
  assert.equal(calls, 0, 'intent only must get a guide');
  const reply = await step(guide.state, inbound('Docker'), services);
  assert.equal(calls, 1, `the factual reply to the skill guide was swallowed; replies=${JSON.stringify(reply.replies)}`);
});

test('ADV-correct-9: intent-only placeholders never become CV facts — خبرة حديثة', async () => {
  const master = startingMaster('accountant');
  const result = await correct(master, [{ op: 'add', section: 'experiences', kind: 'exp_title', text: 'خبرة حديثة' }], 'خبرة حديثة');
  if (result.ok) assert.equal(result.master.clauses.at(-1)!.verbatim, true, 'the placeholder is accepted as verified');
  assert(!result.ok, 'the synonym حديثة bypassed placeholder detection and became a verified job title');
});

async function main() {
  let failed = 0;
  for (const entry of tests) {
    try { await entry.run(); console.log(`PASS ${entry.name}`); }
    catch (error) {
      failed++;
      console.error(`FAIL ${entry.name}`);
      console.error(error instanceof Error ? error.message : error);
    }
  }
  console.log(`${failed}/${tests.length} ADV assertions failed (expected behavior assertions; failures demonstrate breaks)`);
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
