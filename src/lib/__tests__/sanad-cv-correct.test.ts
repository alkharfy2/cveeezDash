import './sanad-test-guard';
import assert from 'node:assert/strict';
import { fakeProvider } from '../sanad/llm/fake';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { applyCorrectionOps, type CorrectionOp } from '../sanad/cv/correct-ops';
import { validateMaster, finishMaster } from '../sanad/cv/master';
import { fixtureMaster } from './sanad-cv-helpers';
import type { MasterCv } from '../sanad/cv/types';

async function main() {
  const master = await fixtureMaster(), original = structuredClone(master);
  for (const input of ['synthetic.contact@example.com', '01012345678', 'synthetic.contact@example.com 01012345678', 'ضيف الإيميل synthetic.contact@example.com والرقم 01012345678 ورتّب الخبرة من الأحدث']) {
    const noModel = fakeProvider({ ops: [] });
    const result = await applyMasterCorrection({ providers: [noModel], readFile: async () => null }, master, input, { dataClass: 'customer' });
    assert(result.ok, input); assert.equal(noModel.calls.length, 0, 'contacts do not call a model');
    assert.equal(result.master.version, master.version + 1); assert.deepEqual(validateMaster(result.master), []);
    if (input.includes('@')) assert.equal(result.master.clauses.find(c => c.id === result.master.sections.contact.email)?.text, 'synthetic.contact@example.com');
    if (input.includes('010')) assert.equal(result.master.clauses.find(c => c.id === result.master.sections.contact.phone)?.text, '01012345678');
  }
  const withoutContacts = structuredClone(master);
  const removed = [withoutContacts.sections.contact.email, withoutContacts.sections.contact.phone];
  withoutContacts.sections.contact.email = null; withoutContacts.sections.contact.phone = null;
  withoutContacts.clauses = withoutContacts.clauses.filter(c => !removed.includes(c.id)); finishMaster(withoutContacts);
  const noModel = fakeProvider({ ops: [] });
  const addedContact = await applyMasterCorrection({ providers: [noModel], readFile: async () => null }, withoutContacts,
    'ضيف بيانات التواصل contact.email / contact.phone: synthetic.contact@example.com 01012345678', { dataClass: 'customer' });
  assert(addedContact.ok); assert.equal(noModel.calls.length, 0);
  assert(addedContact.master.sections.contact.email && addedContact.master.sections.contact.phone);
  assert.deepEqual(validateMaster(addedContact.master), []);
  const legacy = structuredClone(master);
  delete (legacy.sections as Partial<MasterCv['sections']>).activities;
  const activityOps: CorrectionOp[] = [
    { op: 'add', section: 'activities', kind: 'activity_name', text: 'Synthetic Student Ambassador' },
    { op: 'add', section: 'activities.new.organization', kind: 'activity_organization', text: 'Imaginary Campus Club' },
    { op: 'add', section: 'activities.new.date', kind: 'activity_date', text: '2023' },
  ];
  const activityProvider = fakeProvider({ ops: activityOps });
  const activity = await applyMasterCorrection({ providers: [activityProvider], readFile: async () => null }, legacy,
    'Add activity:\nSynthetic Student Ambassador — Imaginary Campus Club — 2023', { dataClass: 'customer' });
  assert(activity.ok); assert.equal(activity.master.sections.activities.length, 1);
  assert.equal(activity.master.sections.activities[0].id, 'a1'); assert.deepEqual(validateMaster(activity.master), []);
  assert(activity.master.clauses.filter(c => c.kind.startsWith('activity_')).every(c => c.verbatim === true));
  assert(activityProvider.calls[0].system.includes('Version: master-correct-v4.'));
  const removedActivity = structuredClone(activity.master), activityName = removedActivity.sections.activities[0].name;
  assert(applyCorrectionOps(removedActivity, [{ op: 'delete', clauseId: activityName }], 'Remove Synthetic Student Ambassador'));
  finishMaster(removedActivity); assert.deepEqual(validateMaster(removedActivity), []);
  assert.deepEqual(removedActivity.sections.activities, []);
  assert(!removedActivity.clauses.some(c => c.kind.startsWith('activity_')));
  const run = (ops: CorrectionOp[], text: string) => applyMasterCorrection({ providers: [fakeProvider({ ops })], readFile: async () => null }, master, text, { dataClass: 'customer' });
  const name = master.sections.name!, bullet = master.sections.experiences[0].bullets[0];
  const changed = await run([{ op: 'replace', clauseId: name, text: 'New Synthetic Person' }], 'My name is New Synthetic Person');
  assert(changed.ok); assert.equal(changed.master.version, 2); assert.notEqual(changed.master.hash, master.hash);
  assert.deepEqual(validateMaster(changed.master), []);
  const clause = changed.master.clauses.find(c => c.id === name)!;
  assert.equal(clause.text, 'New Synthetic Person'); assert.equal(clause.origin, 'customer_edit'); assert.equal(clause.verbatim, true);
  assert.deepEqual(changed.master.clauses.filter(c => c.id !== name), master.clauses.filter(c => c.id !== name));
  const invented = await run([{ op: 'replace', clauseId: name, text: 'Unstated Name' }], 'Please change my name.');
  assert(!invented.ok);
  assert(!(await run([{ op: 'add', section: 'certifications', kind: 'cert_name', text: 'PMP' }], 'Add Excel course')).ok);
  assert(!(await run([{ op: 'add', section: 'certifications', kind: 'cert_name', text: 'CMA' }], 'Add certification: CMA in progress')).ok);
  const reordered = await run([{ op: 'replace', clauseId: name, text: 'Name Synthetic New' }], 'My name should be New Synthetic Name');
  assert(!reordered.ok);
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
  assert(addRole.ok); assert.equal(addRole.master.sections.experiences[0].id, 'x4');
  assert.equal(addRole.master.sections.experiences[0].start, '2024-00');
  assert.equal(addRole.master.sections.experiences[0].end, '2025-00');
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

  // Production failure 1 root cause & Fix A: follow-up ops on a new experience could not guess the created itemId;
  // `section.new.field` binds sequentially to the item created earlier in the same ops list.
  const arMaster = structuredClone(master);
  arMaster.clauses = arMaster.clauses.filter(c => c.id === name || c.id === master.sections.headline);
  arMaster.clauses.find(c => c.id === name)!.text = 'أحمد علي'; arMaster.clauses.find(c => c.id === name)!.lang = 'ar';
  arMaster.clauses.find(c => c.id === master.sections.headline)!.text = 'مهندس إنتاج';
  arMaster.clauses.find(c => c.id === master.sections.headline)!.lang = 'ar';
  arMaster.sections.summary = []; arMaster.sections.contact = { email: null, phone: null, location: null, links: [] };
  arMaster.sections.experiences = []; arMaster.sections.education = []; arMaster.sections.certifications = [];
  arMaster.sections.courses = []; arMaster.sections.skills = []; arMaster.sections.languages = []; arMaster.sections.projects = [];
  finishMaster(arMaster);
  const prodMsg1 = 'عاوز اضيف خبره اني اشتغلت مدير مصنع مكة ستور من سنة 2022 الي 2023';
  // Confirm prime suspect: guessing a wrong/unallocated item id fails atomically.
  for (const guessedSection of ['experiences.x99.company', 'experiences']) {
    const failedGuess = structuredClone(arMaster);
    assert.equal(applyCorrectionOps(failedGuess, [
      { op: 'add', section: 'experiences', kind: 'exp_title', text: 'مدير مصنع' },
      { op: 'add', section: guessedSection, kind: 'exp_company', text: 'مكة ستور' },
    ], prodMsg1), false, `guessed-${guessedSection}-rejected`);
  }
  const prodProvider = fakeProvider({ ops: [
    { op: 'add', section: 'experiences', kind: 'exp_title', text: 'مدير مصنع' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'مكة ستور' },
    { op: 'add', section: 'experiences.new.dates', kind: 'exp_dates', text: '2022 الي 2023' },
  ] });
  const prodFixed = await applyMasterCorrection({ providers: [prodProvider], readFile: async () => null }, arMaster, prodMsg1, { dataClass: 'customer' });
  assert(prodFixed.ok, 'A-production-sentence-1-succeeds');
  assert(prodProvider.calls[0].system.includes('Version: master-correct-v4'), 'A-prompt-version-bumped');
  assert.deepEqual(validateMaster(prodFixed.master), []);
  assert.equal(prodFixed.master.sections.experiences.length, 1);
  const newExp = prodFixed.master.sections.experiences[0];
  assert.equal(prodFixed.master.clauses.find(c => c.id === newExp.title)?.text, 'مدير مصنع');
  assert.equal(prodFixed.master.clauses.find(c => c.id === newExp.company)?.text, 'مكة ستور');
  assert.equal(prodFixed.master.clauses.find(c => c.id === newExp.dates)?.text, '2022 الي 2023');
  assert.equal(newExp.start, '2022-00'); assert.equal(newExp.end, '2023-00');

  // Multiple new items in one correction bind `new` in order; invalid `new` references are rejected atomically.
  const multiNew = await applyMasterCorrection({ providers: [fakeProvider({ ops: [
    { op: 'add', section: 'experiences', kind: 'exp_title', text: 'Title One' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'Co One' },
    { op: 'add', section: 'experiences', kind: 'exp_title', text: 'Title Two' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'Co Two' },
    { op: 'add', section: 'courses', kind: 'course_name', text: 'Safety Course' },
    { op: 'add', section: 'courses.new.provider', kind: 'course_provider', text: 'ITI' },
    { op: 'add', section: 'courses.new.date', kind: 'course_date', text: '2023' },
  ] })], readFile: async () => null }, master, 'Title One Co One. Title Two Co Two. Safety Course ITI 2023', { dataClass: 'customer' });
  assert(multiNew.ok); assert.deepEqual(validateMaster(multiNew.master), []);
  assert.equal(multiNew.master.sections.experiences.length, 5);
  assert.equal(multiNew.master.clauses.find(c => c.id === multiNew.master.sections.experiences[3].company)?.text, 'Co One');
  assert.equal(multiNew.master.clauses.find(c => c.id === multiNew.master.sections.experiences[4].company)?.text, 'Co Two');
  assert.equal(multiNew.master.sections.courses.length, master.sections.courses.length + 1);
  assert.equal(multiNew.master.clauses.find(c => c.id === multiNew.master.sections.courses.at(-1)!.provider)?.text, 'ITI');

  const badNewOps: CorrectionOp[][] = [
    [{ op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'Co One' }],
    [{ op: 'add', section: 'experiences', kind: 'exp_title', text: 'Title One' }, { op: 'add', section: 'experiences.new.company', kind: 'skill', text: 'Co One' }],
    [{ op: 'add', section: 'experiences', kind: 'exp_title', text: 'Title One' }, { op: 'add', section: 'experiences.new.title', kind: 'exp_title', text: 'Co One' }],
    [{ op: 'add', section: 'experiences', kind: 'exp_title', text: 'Title One' }, { op: 'add', section: 'skills.new.name', kind: 'skill', text: 'Co One' }],
  ];
  for (const ops of badNewOps) assert.deepEqual(await run(ops, 'Title One Co One'), { ok: false, error: 'invalid_output' });

  // Cross-script item creation asks for language cleanly without failing on follow-up `.new.` ops.
  const crossScriptNew = await run([
    { op: 'add', section: 'experiences', kind: 'exp_title', text: 'مدير مصنع' },
    { op: 'add', section: 'experiences.new.company', kind: 'exp_company', text: 'مكة ستور' },
    { op: 'add', section: 'experiences.new.dates', kind: 'exp_dates', text: '2022 الي 2023' },
  ], prodMsg1);
  assert(crossScriptNew.ok && crossScriptNew.languageAsk);
  assert.equal(crossScriptNew.master.sections.experiences.length, master.sections.experiences.length);

  // Fix C: generic placeholder titles/names/skills are rejected atomically.
  for (const [section, kind, text] of [
    ['experiences', 'exp_title', 'خبره جديده'],
    ['experiences', 'exp_title', 'خبرة جديدة'],
    ['experiences', 'exp_title', 'خبره'],
    ['experiences', 'exp_title', 'وظيفه جديده'],
    ['experiences', 'exp_title', 'new experience'],
    ['courses', 'course_name', 'دوره جديده'],
    ['skills', 'skill', 'مهاره جديده'],
    ['certifications', 'cert_name', 'شهادة جديدة'],
    ['projects', 'project_name', 'مشروع جديد'],
    ['languages', 'language_name', 'لغة جديدة'],
  ] as const) {
    assert.deepEqual(await run([{ op: 'add', section, kind, text }], `محتاج اضيف ${text}`), { ok: false, error: 'invalid_output' }, `C-placeholder-${text}`);
  }
  console.log('✓ correction operations, deletion cascades, stable ids, dates, provenance, atomic rejection and privacy');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
