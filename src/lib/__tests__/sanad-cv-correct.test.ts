import './sanad-test-guard';
import assert from 'node:assert/strict';
import { fakeProvider } from '../sanad/llm/fake';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { validateMaster } from '../sanad/cv/master';
import { fixtureMaster } from './sanad-cv-helpers';
import type { CorrectionOp } from '../sanad/cv/correct-ops';

async function main() {
  const master = await fixtureMaster(), original = structuredClone(master);
  const run = (ops: CorrectionOp[], text: string) => applyMasterCorrection({ providers: [fakeProvider({ ops })], readFile: async () => null }, master, text, { dataClass: 'customer' });
  const name = master.sections.name!, bullet = master.sections.experiences[0].bullets[0];
  const changed = await run([{ op: 'replace', clauseId: name, text: 'New Synthetic Person' }], 'My name is New Synthetic Person');
  assert(changed.ok); assert.equal(changed.master.version, 2); assert.notEqual(changed.master.hash, master.hash);
  assert.deepEqual(validateMaster(changed.master), []);
  const clause = changed.master.clauses.find(c => c.id === name)!;
  assert.equal(clause.text, 'New Synthetic Person'); assert.equal(clause.origin, 'customer_edit'); assert.equal(clause.verbatim, true);
  assert.deepEqual(changed.master.clauses.filter(c => c.id !== name), master.clauses.filter(c => c.id !== name));
  const invented = await run([{ op: 'replace', clauseId: name, text: 'Unstated Name' }], 'Please change my name.');
  assert(invented.ok); assert.equal(invented.master.clauses.find(c => c.id === name)?.verbatim, false); assert(invented.master.reviewRequired);
  const reordered = await run([{ op: 'replace', clauseId: name, text: 'Name Synthetic New' }], 'New Synthetic Name');
  assert(reordered.ok); assert.equal(reordered.master.clauses.find(c => c.id === name)?.verbatim, false);
  const deleted = await run([{ op: 'delete', clauseId: bullet }], 'Remove the first responsibility.');
  assert(deleted.ok); assert(!deleted.master.clauses.some(c => c.id === bullet)); assert(!deleted.master.sections.experiences[0].bullets.includes(bullet));
  const removedRole = await run([{ op: 'delete', clauseId: master.sections.experiences[0].title }], 'Remove the first role.');
  assert(removedRole.ok); assert.equal(removedRole.master.sections.experiences.length, 2);
  assert.equal(removedRole.master.sections.experiences[0].id, 'x2');
  assert(!removedRole.master.clauses.some(c => c.id === bullet)); assert.deepEqual(validateMaster(removedRole.master), []);
  const added = await run([{ op: 'add', section: 'skills', after: master.sections.skills[0], kind: 'skill', text: 'BIM coordination' }], 'Add BIM coordination');
  assert(added.ok); const newId = `c${master.clauses.length + 1}`;
  assert.equal(added.master.sections.skills[1], newId); assert.equal(added.master.clauses.find(c => c.id === newId)?.verbatim, true);
  const addRole = await run([{ op: 'add', section: 'experiences', kind: 'exp_title', text: 'Project Engineer' },
    { op: 'add', section: 'experiences.x4.company', kind: 'exp_company', text: 'Example Project Company' },
    { op: 'add', section: 'experiences.x4.dates', kind: 'exp_dates', text: '2024 - 2025' },
    { op: 'add', section: 'experiences.x4.bullets', kind: 'exp_bullet', text: 'Reviewed drawings.' }],
  'Project Engineer at Example Project Company, 2024 - 2025. Reviewed drawings.');
  assert(addRole.ok); assert.equal(addRole.master.sections.experiences[3].start, '2024-00');
  assert.equal(addRole.master.sections.experiences[3].end, '2025-00');
  const dates = master.sections.experiences[0].dates!;
  const newDates = await run([{ op: 'replace', clauseId: dates, text: '2023 - Present' }], '2023 - Present');
  assert(newDates.ok); assert.equal(newDates.master.sections.experiences[0].start, '2023-00'); assert.equal(newDates.master.sections.experiences[0].end, 'present');
  const invalidOps: CorrectionOp[][] = [
    [{ op: 'replace', clauseId: 'c9999', text: 'No' }], [{ op: 'delete', clauseId: 'c9999' }],
    [{ op: 'add', section: 'skills', kind: 'exp_title', text: 'Engineer' }],
    [{ op: 'add', section: 'experiences.x1.bullets', kind: 'skill', text: 'Planning' }],
    [{ op: 'add', section: 'skills', after: bullet, kind: 'skill', text: 'Planning' }],
    [{ op: 'add', section: 'contact.email', kind: 'email', text: 'not an email' }],
    [{ op: 'replace', clauseId: name, text: '' }],
    [{ op: 'add', section: '__proto__', kind: 'skill', text: 'Planning' }],
    Array.from({ length: 21 }, () => ({ op: 'delete' as const, clauseId: bullet })),
  ];
  for (const ops of invalidOps) assert.deepEqual(await run(ops, 'Planning'), { ok: false, error: 'invalid_output' });
  const training = fakeProvider({ ops: [{ op: 'delete', clauseId: bullet }] }, { trainsOnInputs: true });
  assert.deepEqual(await applyMasterCorrection({ providers: [training], readFile: async () => null }, master, 'Remove a bullet', { dataClass: 'public' }), { ok: false, error: 'no_provider' });
  assert.equal(training.calls.length, 0); assert.deepEqual(master, original, 'input master must stay immutable');
  console.log('✓ correction operations, deletion cascades, stable ids, dates, provenance, atomic rejection and privacy');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
