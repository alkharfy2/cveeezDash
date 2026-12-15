import './sanad-test-guard';
import assert from 'node:assert/strict';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import type { CorrectionOp } from '../sanad/cv/correct-ops';
import { rawText } from '../sanad/qa/correction-corpus';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { validateMaster } from '../sanad/cv/master';
import type { MasterCv } from '../sanad/cv/types';
import { SYNTHETIC_CVS, startingMaster } from '../sanad/qa/correction-corpus';
import { fakeProvider } from '../sanad/llm/fake';
import { step } from '../sanad/funnel/engine';
import { correctionServices, inbound, reviewState } from './sanad-correction-production-helpers';

const textAt = (master: MasterCv, id: string) => master.clauses.find(c => c.id === id)!.text;
async function correct(master: MasterCv, ops: CorrectionOp[], text: string) {
  const before = structuredClone(master);
  const result = await applyMasterCorrection({ providers: [fakeProvider({ ops })], readFile: async () => null }, master, text, { dataClass: 'customer' });
  assert.deepEqual(master, before);
  if (result.ok) assert.deepEqual(validateMaster(result.master), []);
  return result;
}

async function main() {
  const raw = structuredClone(SYNTHETIC_CVS.engineer.raw);
  raw.courses = [
    { name: 'Advanced SQL', provider: 'Paper Academy', date: null },
    { name: 'Advanced SQL', provider: 'Other Academy', date: null },
  ];
  raw.projects = [
    { name: 'Paper Dashboard', description: 'Built internal dashboards.' },
    { name: 'Other Dashboard', description: 'Built internal dashboards.' },
  ];
  const extracted = masterFromRaw(raw, { kinds: ['text'], textLayer: true, promptVersion: 'synthetic-boundaries' }, rawText(raw), true);
  assert(extracted.ok); const master = extracted.master;

  // A second item section: provider ownership outranks a shared course name for add and delete.
  assert.deepEqual(await correct(master, [{ op: 'add', section: 'courses.r2.date', kind: 'course_date', text: '2026' }],
    'Add 2026 to Advanced SQL at Paper Academy only'), { ok: false, error: 'ambiguous_target' });
  assert.deepEqual(await correct(master, [{ op: 'delete', clauseId: master.sections.courses[1].name }],
    'Delete Advanced SQL at Paper Academy only'), { ok: false, error: 'ambiguous_target' });
  const ownDate = await correct(master, [{ op: 'add', section: 'courses.r1.date', kind: 'course_date', text: '2026' }],
    'Add 2026 to Advanced SQL at Paper Academy only');
  assert(ownDate.ok); assert.equal(textAt(ownDate.master, ownDate.master.sections.courses[0].date!), '2026');
  const ownDelete = await correct(master, [{ op: 'delete', clauseId: master.sections.courses[0].name }],
    'Delete Advanced SQL at Paper Academy only');
  assert(ownDelete.ok); assert.equal(ownDelete.master.sections.courses[0].id, 'r2');
  const sharedEmployerRaw = structuredClone(raw);
  sharedEmployerRaw.experiences.push({ ...structuredClone(raw.experiences[0]), title: 'Support Engineer' });
  const sharedEmployer = masterFromRaw(sharedEmployerRaw, master.source, rawText(sharedEmployerRaw), true);
  assert(sharedEmployer.ok);
  assert.deepEqual(await correct(sharedEmployer.master, [{ op: 'delete', clauseId: sharedEmployer.master.sections.experiences[1].title }],
    'Delete Software Engineer at Paper Labs only'), { ok: false, error: 'ambiguous_target' });

  // Explicit locality applies to project prose, including preservation of matching job prose.
  const first = master.sections.projects[0].description!, second = master.sections.projects[1].description!;
  const local = await correct(master, [{ op: 'replace', clauseId: first, text: 'Built billing APIs.' }],
    'At Paper Dashboard only, replace Built internal dashboards. with Built billing APIs. Keep Other Dashboard unchanged.');
  assert(local.ok); assert.equal(textAt(local.master, first), 'Built billing APIs.');
  assert.deepEqual(local.master.clauses.filter(c => c.id !== first), master.clauses.filter(c => c.id !== first));
  assert.equal(textAt(local.master, second), 'Built internal dashboards.');

  const skillOp: CorrectionOp = { op: 'add', section: 'skills', kind: 'skill', text: 'Docker' };
  const duplicateSkill = await correct(master, [skillOp, { ...skillOp }], 'Add skill: Docker');
  assert(duplicateSkill.ok); assert.equal(duplicateSkill.master.clauses.filter(c => c.kind === 'skill' && c.text === 'Docker').length, 1);
  // Dedupe whole item groups: matching titles with distinct companies still create two jobs.
  const jobs = await correct(master, [
    { op: 'add', section: 'experiences', kind: 'exp_title', text: 'Senior Developer' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'New Paper Systems' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'New Paper Systems' },
    { op: 'add', section: 'experiences', kind: 'exp_title', text: 'Senior Developer' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'New Other Systems' },
  ], 'Add experiences:\nSenior Developer, New Paper Systems\nSenior Developer, New Other Systems');
  assert(jobs.ok); assert.equal(jobs.master.sections.experiences.length, master.sections.experiences.length + 2);
  assert.deepEqual(jobs.master.sections.experiences.slice(-2).map(x => textAt(jobs.master, x.company!)), ['New Paper Systems', 'New Other Systems']);

  assert.deepEqual(await correct(master, [{ op: 'add', section: 'experiences.x1.bullets', kind: 'exp_bullet', text: '2027' }],
    'Add 2027 to the dates for Paper Labs'), { ok: false, error: 'invalid_output' });
  const mixed = await correct(master, [{ op: 'add', section: 'summary', kind: 'summary', text: 'إعداد التقارير باستخدام Python و SQL' }],
    'Add summary: إعداد التقارير باستخدام Python و SQL');
  assert(mixed.ok && mixed.languageAsk); assert.deepEqual(mixed.master, master);

  // A second value/field, from both entry states, is consumed once and returns fresh approval.
  for (const stage of ['active', 'cv_review'] as const) {
    const state = reviewState(); state.stage = stage; state.master!.status = stage === 'active' ? 'approved' : 'awaiting';
    const calls: string[] = [];
    const services = correctionServices(async ({ text }) => {
      calls.push(text);
      return { ok: true, version: 2, hash: 'changed', document: { fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } };
    });
    const turn = await step(state, inbound('غير الايميل إلى synthetic.updated@example.test'), services);
    assert.deepEqual(calls, ['غير الايميل إلى synthetic.updated@example.test']);
    assert.equal(turn.state.master!.status, 'awaiting'); assert.equal(turn.state.master!.editRounds, 1);
    assert(turn.replies.some(r => r.kind === 'document' && r.masterReview?.hash === 'changed'));
  }
  for (const [guide, value] of [['ضيف مهارة', 'Kubernetes'], ['ضيف لغة', 'French']]) {
    const calls: string[] = [];
    const services = correctionServices(async ({ text }) => {
      calls.push(text);
      return { ok: true, version: 2, hash: 'changed', document: { fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } };
    });
    const question = await step(reviewState(), inbound(guide), services);
    assert.equal(calls.length, 0);
    const reply = await step(question.state, inbound(value), services);
    // The guide's section travels with the bare value so the model knows what to add.
    assert.deepEqual(calls, [`${guide}: ${value}`]); assert(reply.replies.some(r => r.kind === 'document'));
    assert.equal(reply.state.master!.pendingAdd, undefined);
  }
  const accountant = startingMaster('accountant');
  for (const text of ['دورة حديثة', 'recent course']) {
    assert.deepEqual(await correct(accountant, [{ op: 'add', section: 'courses', kind: 'course_name', text }], text),
      { ok: false, error: 'invalid_output' });
  }
  console.log('✓ correction classes: provider ownership, local projects, duplicate skills, distinct jobs, add kinds, mixed prose, complete edits, guide replies and recent placeholders');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
