import './sanad-test-guard';
import assert from 'node:assert/strict';
import { fakeProvider } from '../sanad/llm/fake';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { validateMaster, finishMaster } from '../sanad/cv/master';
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
  const reordered = await run([{ op: 'replace', clauseId: name, text: 'Name Synthetic New' }], 'My name should be New Synthetic Name');
  assert(reordered.ok); assert.equal(reordered.master.clauses.find(c => c.id === name)?.verbatim, false);
  for (const op of [{ op: 'replace' as const, clauseId: master.sections.headline!, text: 'New Synthetic Person' },
    { op: 'delete' as const, clauseId: master.sections.headline! }]) {
    assert.deepEqual(await run([op], 'My name is New Synthetic Person'), { ok: false, error: 'ambiguous_target' }, 'COPS-4-name-cannot-target-headline');
  }
  const headline = await run([{ op: 'replace', clauseId: master.sections.headline!, text: 'Project Engineer' }], 'Change my headline: Project Engineer');
  assert(headline.ok, 'COPS-4-explicit-unique-headline');
  const arabicHeadline = await run([{ op: 'replace', clauseId: master.sections.headline!, text: 'مهندس مشاريع' }], 'غير المسمى الوظيفي: مهندس مشاريع');
  assert(arabicHeadline.ok, 'COPS-4-arabic-unique-headline');
  const arabicName = await run([{ op: 'replace', clauseId: name, text: 'أحمد علي' }], 'اسمي أحمد علي');
  assert(arabicName.ok, 'COPS-4-arabic-name-shorthand');
  const unlabelledName = await run([{ op: 'replace', clauseId: name, text: 'Unrelated Person' }], 'Use Unrelated Person');
  assert.deepEqual(unlabelledName, { ok: false, error: 'ambiguous_target' }, 'COPS-4-unique-kind-needs-binding');
  const deleted = await run([{ op: 'delete', clauseId: bullet }], `Remove ${master.clauses.find(c => c.id === bullet)!.text}`);
  assert(deleted.ok); assert(!deleted.master.clauses.some(c => c.id === bullet)); assert(!deleted.master.sections.experiences[0].bullets.includes(bullet));
  assert.deepEqual(deleted.master.clauses, master.clauses.filter(c => c.id !== bullet), 'COPS-2-bullet-deletion-stays-local');
  assert.equal(deleted.master.sections.experiences.length, master.sections.experiences.length, 'COPS-2-bullet-keeps-experience');
  const removedRole = await run([{ op: 'delete', clauseId: master.sections.experiences[0].title }], `Remove ${master.clauses.find(c => c.id === master.sections.experiences[0].title)!.text}`);
  assert(removedRole.ok); assert.equal(removedRole.master.sections.experiences.length, 2);
  assert.equal(removedRole.master.sections.experiences[0].id, 'x2');
  assert(!removedRole.master.clauses.some(c => c.id === bullet)); assert.deepEqual(validateMaster(removedRole.master), []);
  const role = master.sections.experiences[0];
  const roleIds = [role.title, role.company, role.location, role.dates, ...role.bullets];
  const removedClauses = master.clauses.filter(c => roleIds.includes(c.id));
  assert.deepEqual(removedRole.master.clauses, master.clauses.filter(c => !roleIds.includes(c.id)), 'COPS-2-entire-experience-removed');
  assert(removedRole.changes!.includes(`(${removedClauses.length} بنود)`), 'COPS-2-cascade-clause-count');
  for (const c of removedClauses) assert(removedRole.changes!.includes(c.text.slice(0, 40)), `COPS-2-cascade-excerpt-${c.kind}`);
  assert.equal(removedRole.changes!.split('\n').length, 1, 'COPS-2-cascade-is-one-change-entry');
  const cascadeAndAdd = await run([{ op: 'delete', clauseId: role.title }, { op: 'add', section: 'skills', kind: 'skill', text: 'BIM coordination' }],
    `Remove ${master.clauses.find(c => c.id === role.title)!.text}. Add BIM coordination`);
  assert(cascadeAndAdd.ok);
  assert.equal(cascadeAndAdd.changes, `${removedRole.changes}\n+ BIM coordination`, 'COPS-2-cascade-keeps-other-edit-visible');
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
  const newDates = await run([{ op: 'replace', clauseId: dates, text: '2023 - Present' }], `Change ${master.clauses.find(c => c.id === dates)!.text} to 2023 - Present`);
  assert(newDates.ok); assert.equal(newDates.master.sections.experiences[0].start, '2023-00'); assert.equal(newDates.master.sections.experiences[0].end, 'present');
  // C5: the company named by the customer binds the target, even if the model copies the new text.
  const companies = structuredClone(master), companyIds = companies.sections.experiences.map(x => x.company!);
  ['OldCo', 'OtherCo', 'ThirdCo'].forEach((text, i) => { companies.clauses.find(c => c.id === companyIds[i])!.text = text; }); finishMaster(companies);
  const companyBefore = structuredClone(companies);
  const changeCompany = (ops: CorrectionOp[], message = 'Change OldCo to NewCo') => applyMasterCorrection({ providers: [fakeProvider({ ops })], readFile: async () => null }, companies, message, { dataClass: 'customer' });
  for (const op of [{ op: 'replace' as const, clauseId: companyIds[1], text: 'NewCo' }, { op: 'delete' as const, clauseId: companyIds[1] }])
    assert.deepEqual(await changeCompany([op]), { ok: false, error: 'ambiguous_target' }, 'C5-wrong-company-target');
  assert.deepEqual(await changeCompany([{ op: 'replace', clauseId: name, text: 'NewCo' }, { op: 'replace', clauseId: companyIds[1], text: 'NewCo' }]), { ok: false, error: 'ambiguous_target' }, 'C5-whole-correction-rejected');
  const correctCompany = await changeCompany([{ op: 'replace', clauseId: companyIds[0], text: 'NewCo' }]);
  assert(correctCompany.ok); assert.equal(correctCompany.changes, 'OldCo → NewCo', 'C5-code-rendered-replace');
  const byWord = await run([{ op: 'replace', clauseId: master.sections.experiences[0].company!, text: 'NewCo' }], 'Change Imaginary to NewCo');
  assert(byWord.ok, 'C5-distinct-source-word');
  assert.equal(changed.changes, `${master.clauses.find(c => c.id === name)!.text} → New Synthetic Person`, 'C5-unique-kind-control');
  assert.equal(deleted.changes, `− ${master.clauses.find(c => c.id === bullet)!.text}`, 'C5-code-rendered-delete');
  assert.equal(added.changes, '+ BIM coordination', 'C5-code-rendered-add');
  const manyOps: CorrectionOp[] = Array.from({ length: 7 }, (_, i) => ({ op: 'add', section: 'skills', kind: 'skill', text: `Added skill ${i}` }));
  const many = await run(manyOps, manyOps.map(op => op.op === 'add' ? op.text : '').join('\n'));
  assert(many.ok); assert.equal(many.changes, '+ Added skill 0\n+ Added skill 1\n+ Added skill 2\n+ Added skill 3\n+ Added skill 4\nو 2 تعديلات تانية', 'C5-five-line-summary');
  assert.deepEqual(companies, companyBefore, 'C5-atomic-target-rejection');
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
  for (const ops of invalidOps) assert.deepEqual(await run(ops, 'Change my name to Planning'), { ok: false, error: 'invalid_output' });
  const training = fakeProvider({ ops: [{ op: 'delete', clauseId: bullet }] }, { trainsOnInputs: true });
  assert.deepEqual(await applyMasterCorrection({ providers: [training], readFile: async () => null }, master, 'Remove a bullet', { dataClass: 'public' }), { ok: false, error: 'no_provider' });
  assert.equal(training.calls.length, 0); assert.deepEqual(master, original, 'input master must stay immutable');
  console.log('✓ correction operations, deletion cascades, stable ids, dates, provenance, atomic rejection and privacy');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
