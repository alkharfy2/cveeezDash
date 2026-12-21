import './sanad-test-guard';
import assert from 'node:assert/strict';
import { productionCases, replay, inbound, reviewState, correctionServices } from './sanad-correction-production-helpers';
import { applyCorrectionOps, type CorrectionOp } from '../sanad/cv/correct-ops';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { finishMaster, validateMaster } from '../sanad/cv/master';
import { fakeProvider } from '../sanad/llm/fake';
import { startingMaster } from '../sanad/qa/correction-corpus';
import { sectionSnapshot } from '../sanad/qa/score-correction';
import { step } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import { inventCvDetails, isVague } from '../sanad/funnel/grammar';
import type { MasterReplyOutcome } from '../sanad/funnel/types';

const text = (turn: Awaited<ReturnType<typeof step>>) => turn.replies.flatMap(r => r.kind === 'text' ? [r.text] : []).join('\n');
async function main() {
  assert.equal(productionCases.length, 40);
  for (const test of productionCases) {
    const r = await replay(test);
    assert.equal(r.turn.handoff, null, test.id);
    assert(r.turn.replies.length, test.id);
    if (test.expect.outcome === 'applied') {
      assert(r.applied && r.outcome?.ok, test.id);
      assert.deepEqual(r.problems, [], test.id);
      assert.deepEqual(validateMaster(r.after), [], test.id);
      const expected = [test.expect, ...(test.expect.also ?? [])];
      for (const expectation of expected) {
        const value = sectionSnapshot(r.after, expectation.section);
        for (const required of expectation.present) assert(value.includes(required), `${test.id}: ${required}`);
        for (const forbidden of expectation.absent) assert(!value.includes(forbidden), `${test.id}: ${forbidden}`);
      }
      for (const section of test.expect.unchanged) {
        // The existing consistency intent permits an exactly matching headline.
        if (test.id.endsWith('-title') && section === 'headline') continue;
        assert.equal(sectionSnapshot(r.after, section), sectionSnapshot(r.before, section), `${test.id}: collateral ${section}`);
      }
      assert.equal(r.turn.state.master?.failures, 0);
      assert(r.turn.replies.some(reply => reply.kind === 'document'), test.id);
    } else {
      assert.deepEqual(r.after, r.before, test.id);
      assert(!r.turn.replies.some(reply => reply.kind === 'document'), test.id);
      if (test.id.endsWith('-missing-item')) {
        assert.equal(r.applied, false);
        assert.equal(text(r.turn), copy.MASTER_ITEM_NOT_FOUND);
      } else assert.equal(r.calls.length, 0, `${test.id}: deterministic grammar`);
      if (test.id.endsWith('-vague')) assert.equal(text(r.turn), copy.MASTER_VAGUE_ASK);
      if (test.id.endsWith('-invent')) assert.equal(text(r.turn), copy.MASTER_REAL_DETAILS);
    }
    if (r.calls.length) {
      const request = r.calls[0], input = JSON.parse(request.user.split('\n<<<CORRECTION>>>')[0]);
      assert(request.system.includes('master-correct-v4'));
      assert(request.system.includes('return {ops: []}'));
      assert(input.targets.some((c: { id: string; kind: string; section: string }) =>
        c.id === 'c10' && c.kind === 'exp_dates' && c.section === 'experiences.x1.dates'));
      assert(input.targets.some((c: { id: string; kind: string }) => c.id === 'c7' && c.kind === 'exp_title'));
    }
  }
  console.log('✓ all 40 production recordings replay through operation validation and the engine; mixed render cases excluded');

  const master = startingMaster('engineer');
  const run = (ops: CorrectionOp[], request: string) => applyMasterCorrection({ providers: [fakeProvider({ ops })],
    readFile: async () => null }, master, request, { dataClass: 'customer' });
  for (const [kind, id, value] of [['phone', 'c5', '01099999999'], ['email', 'c4', 'unstated@example.invalid']] as const) {
    const rejected = await run([{ op: 'replace', clauseId: id, text: value }], `Change my ${kind}`);
    assert.deepEqual(rejected, { ok: false, error: 'invalid_output' });
    const deleteAndInvent = await run([{ op: 'delete', clauseId: id },
      { op: 'add', section: `contact.${kind}`, kind, text: value }], `Change my ${kind}`);
    assert.deepEqual(deleteAndInvent, { ok: false, error: 'invalid_output' });
  }
  for (const id of ['c7', 'c11', 'c3']) {
    const wrongKind = await run([{ op: 'replace', clauseId: id, text: '2022 - 2025' }],
      'Change my Paper Labs job title and summary to 2022 - 2025');
    assert(!wrongKind.ok, `date cannot replace ${id}`);
    assert.equal(master.clauses.find(c => c.id === 'c11')!.text, 'Built internal dashboards.');
  }
  assert.deepEqual(await run([{ op: 'replace', clauseId: 'c10', text: 'Team Lead' }],
    'Change Paper Labs dates to Team Lead'), { ok: false, error: 'invalid_output' });
  const engineerDates = productionCases.find(test => test.id === 'engineer-dates')!;
  const wrongBullet = await replay({ ...engineerDates, ops: [[{ op: 'replace', clauseId: 'c11', text: '2022 - 2025' }]] });
  assert.equal(wrongBullet.applied, false); assert.deepEqual(wrongBullet.after, wrongBullet.before);
  assert.equal(wrongBullet.turn.handoff, null); assert.equal(text(wrongBullet.turn), copy.MASTER_EDIT_REASK);
  assert(!wrongBullet.turn.replies.some(r => r.kind === 'document'));
  const noOps = await run([], 'Change my job at Unknown Company to Team Lead');
  assert.deepEqual(noOps, { ok: false, error: 'missing_item' });
  for (const request of ['Change my job at Paper to Team Lead', 'Change my job at Paper Labs to Team Lead']) {
    const named = await run([{ op: 'replace', clauseId: 'c7', text: 'Team Lead' }], request);
    // Partial selectors are left to the existing binding validator, never falsely marked missing.
    assert(named.ok || named.error !== 'missing_item');
  }
  const unknown = await run([{ op: 'delete', clauseId: 'c99999' }], 'Delete Web Foundations');
  assert.deepEqual(unknown, { ok: false, error: 'invalid_output' });
  const deleted = structuredClone(master);
  assert(applyCorrectionOps(deleted, [
    { op: 'delete', clauseId: 'c20' }, { op: 'delete', clauseId: 'c21' }, { op: 'delete', clauseId: 'c22' },
    { op: 'delete', clauseId: 'c20' },
  ], 'Delete Web Foundations'));
  assert.equal(deleted.sections.courses.length, 0);
  finishMaster(deleted); assert.deepEqual(validateMaster(deleted), []);
  assert(!applyCorrectionOps(structuredClone(master), [{ op: 'delete', clauseId: 'c20' },
    { op: 'delete', clauseId: 'c99999' }], 'Delete Web Foundations'), 'only ids removed by this batch become no-ops');
  console.log('✓ contacts stay verbatim; date-kind mismatches and unknown deletes fail; redundant deletes are harmless');

  const title = master.clauses.find(c => c.id === 'c7')!;
  const duplicate = structuredClone(master), id = 'c999';
  duplicate.clauses.push({ ...title, id });
  duplicate.clauses.push({ ...master.clauses.find(c => c.kind === 'exp_company')!, id: 'c1000', text: 'Other Labs' });
  duplicate.sections.experiences.push({ ...duplicate.sections.experiences[0], id: 'x2', title: id,
    company: 'c1000', dates: null, location: null, start: null, end: null, bullets: [] });
  finishMaster(duplicate);
  const corrected = await applyMasterCorrection({ providers: [fakeProvider({ ops: [{ op: 'replace', clauseId: 'c7', text: 'Backend Engineer' }] })],
    readFile: async () => null }, duplicate, 'Change my Paper Labs job title to Backend Engineer', { dataClass: 'customer' });
  assert(corrected.ok);
  assert.equal(corrected.master.clauses.find(c => c.id === id)!.text, title.text, 'another job with the identical title stays unchanged');
  assert.deepEqual(validateMaster(corrected.master), []);
  assert.equal(corrected.master.clauses.find(c => c.id === master.sections.headline)!.text, 'Backend Engineer');
  assert.equal(corrected.master.clauses.find(c => c.kind === 'summary')!.text,
    master.clauses.find(c => c.kind === 'summary')!.text);
  const longer = structuredClone(duplicate);
  longer.clauses.find(c => c.id === master.sections.headline)!.text = 'Software Engineer building APIs';
  longer.clauses.find(c => c.id === id)!.text = 'Senior Software Engineer';
  finishMaster(longer);
  assert(applyCorrectionOps(longer, [{ op: 'replace', clauseId: 'c7', text: 'Backend Engineer' }],
    'Change my Paper Labs job title to Backend Engineer'));
  assert.equal(longer.clauses.find(c => c.id === master.sections.headline)!.text, 'Software Engineer building APIs');
  assert.equal(longer.clauses.find(c => c.id === id)!.text, 'Senior Software Engineer');
  console.log('✓ a job title changes only its own item and an exactly matching headline');

  for (const error of ['ambiguous_target', 'no_change', 'invalid_output', 'unreadable', 'precheck', 'unavailable', 'budget_exhausted'] as const) {
    const counter = error === 'ambiguous_target' || error === 'no_change' ? 'unclearEdits' : 'failures';
    const services = correctionServices(async () => ({ ok: false, error }));
    const first = await step(reviewState(), inbound('Change Paper Labs dates to 2022 - 2025 and add Docker to skills'), services);
    assert.equal(first.handoff, null); assert.equal(first.state.master?.[counter], 1);
    assert.equal(first.state.master?.editRounds, 0); assert.equal(text(first), copy.MASTER_EDIT_REASK);
    assert(!text(first).includes(copy.MASTER_ADD_GUIDES.skill));
    const second = await step(first.state, inbound('Change Paper Labs dates to 2022 - 2025'), services);
    assert.equal(second.handoff, null); assert.equal(second.state.master?.[counter], 2);
    assert.equal(text(second), copy.MASTER_EDIT_EXIT);
    const third = await step(second.state, inbound('Change Paper Labs dates to 2022 - 2025'), services);
    assert.equal(third.handoff?.reason, counter === 'unclearEdits' ? 'master_edit_unclear' : 'master_edit_failed');
  }
  const services = correctionServices(async () => ({ ok: false, error: 'invalid_output' }));
  for (const test of productionCases.filter(test => test.id.endsWith('-multi'))) {
    const failed = await step(reviewState(), inbound(test.request), services);
    assert.equal(text(failed), copy.MASTER_EDIT_REASK, `${test.id}: rejected mixed edit re-asks`);
    assert.equal(failed.handoff, null);
  }
  for (const request of ['عاوز اضيف كورس PMP', 'Add course PMP']) {
    const first = await step(reviewState(), inbound(request), services);
    assert.equal(text(first), copy.MASTER_ADD_GUIDES.course);
    assert.equal(first.state.master?.failures, 1); assert.equal(first.handoff, null);
    const second = await step(first.state, inbound(request), services);
    assert.equal(second.handoff, null); assert.equal(second.state.master?.failures, 2);
    assert.equal(text(second), copy.MASTER_EDIT_EXIT);
    const third = await step(second.state, inbound(request), services);
    assert.equal(third.handoff?.reason, 'master_edit_failed');
  }
  let turn = await step(reviewState(), inbound('Change Paper Labs dates to 2022 - 2025'), services);
  services.correctMaster = async () => ({ ok: true, version: 2, hash: 'new',
    document: { fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } });
  turn = await step(turn.state, inbound('Change Paper Labs dates to 2022 - 2025'), services);
  assert.equal(turn.state.master?.failures, 0);
  turn = await step(turn.state, inbound('عدّل'), services);
  services.correctMaster = async () => ({ ok: false, error: 'ambiguous_target' });
  turn = await step(turn.state, inbound('Change Paper Labs dates to 2022 - 2025'), services);
  assert.equal(turn.handoff, null); assert.equal(turn.state.master?.unclearEdits, 1);
  for (const outcome of [{ ok: false, error: 'missing_item' },
    { ok: false, error: 'language_mismatch', languageAsk: 'اكتب المسمى بالعربي' }] satisfies MasterReplyOutcome[]) {
    services.correctMaster = async () => outcome;
    turn = { ...turn, state: reviewState() };
    for (let i = 0; i < 3; i++) {
      turn = await step(turn.state, inbound('Change my job at Unknown Corp to Team Lead'), services);
      assert.equal(turn.state.master?.unclearEdits, i + 1);
      assert.equal(turn.state.master?.failures, 0);
      if (i < 2) assert.equal(turn.handoff, null);
      else assert.equal(turn.handoff?.reason, 'master_edit_unclear');
    }
  }
  services.correctMaster = async () => ({ ok: false, error: 'master_pdf_gate' });
  const gate = await step(reviewState(), inbound('Change Paper Labs dates to 2022 - 2025'), services);
  assert.equal(gate.handoff?.reason, 'master_pdf_gate');
  assert.deepEqual(gate.events.find(e => e.name === 'master_edit_failed')?.meta,
    { error: 'master_pdf_gate', counter: 'failure', n: 1 });
  assert(isVague('خليه أحسن شوية')); assert(isVague('Make it more professional'));
  assert(inventCvDetails('اكتبلي خبرات وشهادات من عندك')); assert(inventCvDetails('Invent impressive work experience and certifications for me'));
  assert(!isVague('Make my headline more professional: Backend Engineer'));
  console.log('✓ first rejection re-asks, second offers an exit, third hands off; success resets failures; PDF gate unchanged');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
