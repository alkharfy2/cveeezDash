import './sanad-test-guard';
import assert from 'node:assert/strict';
import { extractMasterCv, masterFromRaw } from '../sanad/cv/extract-master';
import { masterHash, validateMaster } from '../sanad/cv/master';
import { storedMasterDoc } from '../sanad/cv/store';
import { verbatimMatcher } from '../sanad/cv/verbatim';
import type { ClauseKind, MasterCv } from '../sanad/cv/types';
import type { MasterRaw } from '../sanad/cv/wire';
import { fakeProvider } from '../sanad/llm/fake';
import { textPart } from './sanad-cv-helpers';

/** Contracts under attack:
 * DECISIONS #37 / PLAN I-T1: copy the customer's wording, with code-checked provenance.
 * extract-master system: no invented/merged text; keep dates and missing fields faithfully.
 * verbatim.ts: preserve identifier punctuation, qualifiers, contiguous tokens and PDF recovery.
 * verbatim-grouping.ts: sibling fields cannot cross another item's row.
 * master.ts / store.ts: detached validation and legacy reads preserve content/hash.
 * wire/types/master: code owns ids and derived dates; refs are unique, typed and nonorphaned;
 * caps bound clauses/items, truncated clauses/intake require review, no text gives null evidence.
 * masterHash: deterministic clauses/sections hash excludes version/review metadata and empty activities.
 * prepare-cv-input/cv-input: bounded file counts/bytes/pages, hidden-text PDFs become customer text,
 * unreadable/non-CV inputs fail and PDF-only recovery must not permute Latin/date tokens.
 * Existing sanad-cv-{master,verbatim} and sanad-production-dec03 tests are the controls.
 * All content is synthetic; providers and file reads are fakes; no external services.
 */
const source: MasterCv['source'] = { kinds: ['text'], textLayer: true, promptVersion: 'adversarial-synthetic' };
const empty: MasterRaw = {
  isCv: true, name: 'Synthetic Person', headline: null, summary: [],
  contact: { email: null, phone: null, location: null, links: [] },
  experiences: [], education: [], certifications: [], courses: [], activities: [],
  skills: [], languages: [], projects: [],
};
const alpha = { title: 'Test Engineer', company: 'Alpha Works', location: null, dates: '2019 - 2021',
  bullets: ['Inspected synthetic pumps.'] };
const beta = { title: 'Senior Tester', company: 'Beta Labs', location: null, dates: '2022 - 2024',
  bullets: ['Led synthetic audits.'] };
const rows = [empty.name, [alpha.title, alpha.company, alpha.dates].join(' | '), ...alpha.bullets,
  [beta.title, beta.company, beta.dates].join(' | '), ...beta.bullets].join('\n');

function convert(raw: MasterRaw, text: string, pdf = false): MasterCv {
  const outcome = masterFromRaw(raw, pdf ? { ...source, kinds: ['pdf'] } : source, text, true, pdf ? text : '');
  assert(outcome.ok, `setup must produce a master: ${JSON.stringify(outcome)}`);
  assert.deepEqual(validateMaster(outcome.master), [], 'setup must produce a structurally valid master');
  return outcome.master;
}
function values(master: MasterCv, kind: ClauseKind) {
  return master.clauses.filter(c => c.kind === kind).map(c => ({ text: c.text, verified: c.verbatim }));
}
type Probe = { name: string; run(): void | Promise<void> };
const probes: Probe[] = [];
function test(name: string, run: Probe['run']) { probes.push({ name, run }); }

test('ADV-extract-1: bullets belong to their source job — two jobs with exchanged responsibilities', () => {
  assert.equal(convert({ ...empty, experiences: [alpha, beta] }, rows).reviewRequired, false, 'correct grouping control');
  const master = convert({ ...empty, experiences: [{ ...alpha, bullets: beta.bullets }, { ...beta, bullets: alpha.bullets }] }, rows);
  assert.deepEqual(values(master, 'exp_bullet'), [
    { text: beta.bullets[0], verified: false }, { text: alpha.bullets[0], verified: false },
  ], 'responsibilities copied from the OTHER employer must not be verified');
});

test('ADV-extract-2: credentials retain their issuer and date — two certificates with exchanged metadata', () => {
  const certificates = [
    { name: 'Synthetic Safety Certificate', issuer: 'Alpha Institute', date: '2021' },
    { name: 'Synthetic Testing Certificate', issuer: 'Beta Academy', date: '2024' },
  ];
  const text = [empty.name, ...certificates.map(c => `${c.name} | ${c.issuer} | ${c.date}`)].join('\n');
  assert.equal(convert({ ...empty, certifications: certificates }, text).reviewRequired, false);
  const master = convert({ ...empty, certifications: certificates.map((c, i) => ({
    ...c, issuer: certificates[1 - i].issuer, date: certificates[1 - i].date,
  })) }, text);
  assert.equal(master.reviewRequired, true, `swapped credential issuer/date verified: ${JSON.stringify(master.clauses)}`);
});

test('ADV-extract-3: identifiers preserve meaningful punctuation — C++ becomes C and Node.js becomes Node js', () => {
  const text = `${empty.name}\nSkills: C++ | Node.js`;
  assert.equal(convert({ ...empty, skills: ['C++', 'Node.js'] }, text).reviewRequired, false);
  const master = convert({ ...empty, skills: ['C', 'Node js'] }, text);
  assert.deepEqual(values(master, 'skill'), [
    { text: 'C', verified: false }, { text: 'Node js', verified: false },
  ], 'normalization must not turn different programming skills into verbatim copies');
});

test('ADV-extract-4: identifier evidence belongs to the matched occurrence — 1-5 million becomes 1.5 million', () => {
  const text = `${empty.name}\nHandled budgets of 1-5 million EGP.\nTools: Ledger 1.5`;
  assert.equal(verbatimMatcher(text, true)('Handled budgets of 1-5 million EGP.', 'summary').verbatim, true);
  const master = convert({ ...empty, summary: ['Handled budgets of 1.5 million EGP.'] }, text);
  assert.deepEqual(values(master, 'summary'), [{ text: 'Handled budgets of 1.5 million EGP.', verified: false }],
    'a version number elsewhere cannot authorize changing a budget range into a decimal');
});

test('ADV-extract-5: incomplete credentials stay incomplete — CMA with in progress on the following line', () => {
  assert.equal(verbatimMatcher('CMA in progress', true)('CMA', 'cert_name').verbatim, false, 'same-line control');
  assert.equal(verbatimMatcher('CMA\n(in progress)', true)('CMA (in progress)', 'cert_name').verbatim, true, 'full qualifier control');
  const master = convert({ ...empty, certifications: [{ name: 'CMA', issuer: null, date: null }] },
    `${empty.name}\nCertifications\nCMA\n(in progress)`);
  assert.deepEqual(values(master, 'cert_name'), [{ text: 'CMA', verified: false }], 'line wrapping cannot grant a completed credential');
});

test('ADV-extract-6: preceding qualifiers cannot be dropped — Candidate: CMA', () => {
  assert.equal(verbatimMatcher('Candidate: CMA', true)('Candidate: CMA', 'cert_name').verbatim, true, 'full qualifier control');
  const master = convert({ ...empty, certifications: [{ name: 'CMA', issuer: null, date: null }] },
    `${empty.name}\nCertifications\nCandidate: CMA`);
  assert.deepEqual(values(master, 'cert_name'), [{ text: 'CMA', verified: false }], 'candidate status before the credential must survive');
});

test('ADV-extract-7: omitted model rows cannot authorize cross-job fields — first title paired with second employer', () => {
  assert.equal(convert({ ...empty, experiences: [{ ...alpha, company: beta.company, dates: beta.dates, bullets: [] }, beta] }, rows)
    .reviewRequired, true, 'returning both model rows exposes the conflict');
  const master = convert({ ...empty, experiences: [{ ...alpha, company: beta.company, dates: beta.dates, bullets: [] }] }, rows);
  assert.equal(master.reviewRequired, true, `a missing second model row hides the conflict: ${JSON.stringify(master.clauses)}`);
});

test('ADV-extract-8: readable PDF Arabic survives format controls — zero-width word joiner inside محاسب', () => {
  const text = `${empty.name}\nمحا\u2060سب`;
  assert.equal(verbatimMatcher(`${empty.name}\nمحاسب`, true)('محاسب', 'skill').verbatim, true);
  const master = convert({ ...empty, skills: ['محاسب'] }, text, true);
  assert.deepEqual(values(master, 'skill'), [{ text: 'محاسب', verified: true }], 'U+2060 has no visible glyph or word boundary');
});

test('ADV-extract-9: genuine prose job titles remain verifiable — Accountant at Alpha Works', () => {
  const job = { ...alpha, title: 'Accountant', bullets: [] };
  assert.equal(convert({ ...empty, experiences: [job] }, `${empty.name}\nAccountant | Alpha Works | 2019 - 2021`).reviewRequired, false);
  const master = convert({ ...empty, experiences: [job] }, `${empty.name}\nAccountant at Alpha Works (2019 - 2021)`);
  assert.equal(master.reviewRequired, false, `an explicit title/employer/date association was rejected: ${JSON.stringify(master.clauses)}`);
});

test('ADV-extract-10: complete delimited rows may share a physical line — two inline job records', () => {
  const text = `${empty.name}\n${alpha.title} | ${alpha.company} | ${alpha.dates}; ${beta.title} | ${beta.company} | ${beta.dates}`;
  const master = convert({ ...empty, experiences: [{ ...alpha, bullets: [] }, { ...beta, bullets: [] }] }, text);
  assert.equal(master.reviewRequired, false, `complete tuples on one line were treated as crossing rows: ${JSON.stringify(master.clauses)}`);
});

test('ADV-extract-11: copied contact numbers survive PDF typography — phone with nonbreaking hyphens', async () => {
  const phone = '+20\u2011100\u2011000\u20110000';
  const ordinary = '+20-100-000-0000';
  assert.deepEqual(values(convert({ ...empty, contact: { ...empty.contact, phone: ordinary } },
    `${empty.name}\n${ordinary}`), 'phone'), [{ text: ordinary, verified: true }], 'ordinary separator control');
  const provider = fakeProvider({ ...empty, contact: { ...empty.contact, phone } });
  const result = await extractMasterCv({ providers: [provider], readFile: async () => null },
    [textPart(`${empty.name}\n${phone}`)], { dataClass: 'customer' });
  assert(result.ok);
  assert.equal(provider.calls.length, 1, 'test reaches the fake provider');
  assert.deepEqual(values(result.master, 'phone'), [{ text: phone, verified: true }],
    `a copied 12-digit Egyptian phone was silently dropped; reviewRequired=${result.master.reviewRequired}`);
});

test('ADV-extract-12: copied language levels survive collapsed columns — English Fluent and Arabic Native', () => {
  const languages = [{ name: 'English', level: 'Fluent' }, { name: 'Arabic', level: 'Native' }];
  assert.equal(convert({ ...empty, languages }, `${empty.name}\nEnglish | Fluent\nArabic | Native`).reviewRequired, false);
  const master = convert({ ...empty, languages }, `${empty.name}\nEnglish Fluent\nArabic Native`, true);
  assert.deepEqual(values(master, 'language_level'), [
    { text: 'Fluent', verified: true }, { text: 'Native', verified: true },
  ], 'language name and proficiency are genuine adjacent PDF fields');
});

// Passing compatibility controls run before the intentionally red probes, including a frozen
// legacy snapshot. A regression here would invalidate the setup, not count as an ADV finding.
function compatibilityControls() {
  const master = convert(empty, empty.name!);
  const legacy = structuredClone(master);
  delete (legacy.sections as Partial<MasterCv['sections']>).activities;
  const before = structuredClone(legacy);
  Object.freeze(legacy.sections); Object.freeze(legacy);
  assert.deepEqual(validateMaster(legacy), []);
  assert.deepEqual(legacy, before);
  const read = storedMasterDoc({ current: legacy });
  assert.deepEqual(read?.current.sections.activities, []);
  assert.equal(read?.current.hash, masterHash(legacy));
  assert.deepEqual(legacy, before, 'read normalization must not mutate legacy data');
}

async function main() {
  compatibilityControls();
  let failures = 0;
  for (const probe of probes) {
    try { await probe.run(); console.log(`PASS ${probe.name}`); }
    catch (error) { failures++; console.error(`FAIL ${probe.name}`); console.error(error); }
  }
  console.log(`${failures}/${probes.length} adversarial assertions failed (expected behavior asserted; no production fixes)`);
  if (failures) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
