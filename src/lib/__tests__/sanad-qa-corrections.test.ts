import './sanad-test-guard';
import assert from 'node:assert/strict';
import { CORRECTION_CORPUS, SYNTHETIC_CVS, startingMaster, type CorrectionCase } from '../sanad/qa/correction-corpus';
import { finishMaster, validateMaster } from '../sanad/cv/master';
import { MasterRawSchema } from '../sanad/cv/wire';
import { scoreCorrection, sectionSnapshot, type CorrectionObservation } from '../sanad/qa/score-correction';
import { MASTER_EDIT_ASK } from '../sanad/funnel/copy';

assert(CORRECTION_CORPUS.length >= 55);
assert.equal(CORRECTION_CORPUS.length, new Set(CORRECTION_CORPUS.map(c => c.id)).size);
for (const [cv, source] of Object.entries(SYNTHETIC_CVS)) {
  assert(MasterRawSchema.safeParse(source.raw).success);
  const master = startingMaster(cv as CorrectionCase['cv']);
  assert.deepEqual(validateMaster(master), []);
  assert.equal(master.reviewRequired, false, `${cv}: verbatim deterministic starting master`);
  assert.deepEqual(master, startingMaster(cv as CorrectionCase['cv']));
  for (const c of master.clauses) assert(source.text.includes(c.text));
}
for (const c of CORRECTION_CORPUS) {
  assert(c.request.trim() && c.expect);
  if (c.intentOnly) assert.equal(c.expect.outcome, 'asked');
  if (c.expect.outcome === 'applied') {
    assert(c.expect.section && c.expect.present && c.expect.absent && c.expect.unchanged.length);
    assert(!c.expect.unchanged.includes(c.expect.section));
  }
}
assert(CORRECTION_CORPUS.filter(c => c.intentOnly).length >= 8);
assert(CORRECTION_CORPUS.some(c => c.request.includes('3ayez')));
console.log(`✓ corpus: ${CORRECTION_CORPUS.length} unique cases, three valid verbatim synthetic masters, intent-only expectations`);

const before = startingMaster('engineer');
const test: CorrectionCase = { id: 'test-phone', cv: 'engineer', request: 'Change phone to 01000000707',
  expect: { outcome: 'applied', section: 'contact', present: ['01000000707'], absent: ['01000000202'],
    unchanged: ['experiences', 'skills', 'name'] } };
function observation(): CorrectionObservation {
  const after = structuredClone(before);
  after.clauses.find(c => c.id === after.sections.contact.phone)!.text = '01000000707';
  after.version++; finishMaster(after);
  return { before, after, replies: [{ kind: 'document', fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'Updated' }],
    events: [{ name: 'master_edited' }], handoff: false, gateProblems: [] };
}
assert.equal(scoreCorrection(test, observation()).pass, true);
const mutations: [string, (o: CorrectionObservation) => void][] = [
  ['wrong_outcome', o => { o.after = before; }],
  ['missing_text', o => { o.after.clauses.find(c => c.id === o.after.sections.contact.phone)!.text = '01000000808'; }],
  ['forbidden_text', o => { o.after.clauses.find(c => c.id === o.after.sections.contact.phone)!.text = '01000000202'; }],
  ['collateral_change', o => { o.after.clauses.find(c => c.id === o.after.sections.name)!.text = 'Another invented name'; }],
  ['gate_failed:clipped,poppler:split_words', o => { o.gateProblems = ['poppler:split_words', 'clipped', 'clipped']; }],
  ['no_reply', o => { o.replies = [{ kind: 'text', text: '   ' }]; }],
  ['handoff', o => { o.handoff = true; }],
  ['error:budget_exhausted', o => { o.error = 'budget_exhausted'; }],
];
for (const [code, mutate] of mutations) {
  const o = observation(); mutate(o);
  assert(scoreCorrection(test, o).reasons.includes(code), code);
}
// Same section ids, different clause text must fail the byte-identity check.
const collateral = observation();
collateral.after.clauses.find(c => c.id === collateral.after.sections.skills[0])!.text = 'Unrequested skill';
assert.notEqual(sectionSnapshot(before, 'skills'), sectionSnapshot(collateral.after, 'skills'));
assert(scoreCorrection(test, collateral).reasons.includes('collateral_change'));
const askTest: CorrectionCase = { id: 'intent', cv: 'engineer', request: 'I want to edit', expect: { outcome: 'asked' }, intentOnly: true };
const ask: CorrectionObservation = { ...observation(), after: before, events: [], replies: [{ kind: 'text', text: MASTER_EDIT_ASK }] };
assert.equal(scoreCorrection(askTest, ask).pass, true);
ask.after = observation().after;
assert(scoreCorrection(askTest, ask).reasons.includes('collateral_change'));
const reject = { ...ask, after: before, replies: [{ kind: 'text' as const, text: 'This request is refused.' }] };
assert.equal(scoreCorrection({ ...askTest, expect: { outcome: 'rejected' } }, reject).pass, true);
assert.equal(scoreCorrection(askTest, reject).pass, false);
// Required fields must belong to ONE changed experience, rather than being scattered across items.
const grouped = observation();
const experienceTest: CorrectionCase = { ...test, expect: { outcome: 'applied', section: 'experiences',
  present: ['Software Engineer', 'Other Company'], absent: [], unchanged: [] } };
grouped.after.sections.experiences.push({ ...structuredClone(grouped.after.sections.experiences[0]), id: 'x2', title: 'c999', company: 'c998' });
grouped.after.clauses.push({ ...before.clauses[0], id: 'c999', kind: 'exp_title', text: 'Other title' },
  { ...before.clauses[0], id: 'c998', kind: 'exp_company', text: 'Other Company' });
assert(scoreCorrection(experienceTest, grouped).reasons.includes('missing_text'));
console.log('✓ scorer: pass, all eight reason classes, unchanged clauses, clarification/refusal distinction, changed-item grouping');
