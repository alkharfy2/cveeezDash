import './sanad-test-guard';
import assert from 'node:assert/strict';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { validateMaster } from '../sanad/cv/master';
import { verbatimMatcher } from '../sanad/cv/verbatim';
import type { MasterRaw } from '../sanad/cv/wire';

const empty: MasterRaw = { isCv: true, name: 'Synthetic Person', headline: null, summary: [],
  contact: { email: null, phone: null, location: null, links: [] }, experiences: [], education: [],
  certifications: [], courses: [], activities: [], skills: [], languages: [], projects: [] };
function convert(raw: Partial<MasterRaw>, text: string, pdf = false) {
  const result = masterFromRaw({ ...empty, ...raw }, { kinds: [pdf ? 'pdf' : 'text'], textLayer: true,
    promptVersion: 'synthetic' }, `${empty.name}\n${text}`, true);
  assert(result.ok); assert.deepEqual(validateMaster(result.master), []);
  return result.master;
}
const copied = (source: string, text: string, kind: Parameters<ReturnType<typeof verbatimMatcher>>[1] = 'skill') =>
  verbatimMatcher(source, true)(text, kind).verbatim;

// ADV 1: the same ownership rule covers education notes and repeated job titles.
const schools = [
  { degree: 'Bachelor of Testing', field: null, institution: 'Alpha University', dates: '2018', notes: ['Studied pumps.'] },
  { degree: 'Master of Testing', field: null, institution: 'Beta University', dates: '2022', notes: ['Studied turbines.'] },
];
const schoolText = schools.map(x => `${x.degree} | ${x.institution} | ${x.dates}\n${x.notes[0]}`).join('\n');
assert(!convert({ education: schools }, schoolText).reviewRequired);
assert(convert({ education: schools.map((x, i) => ({ ...x, notes: schools[1 - i].notes })) }, schoolText)
  .clauses.filter(c => c.kind === 'edu_note').every(c => c.verbatim === false));
const jobs = [
  { title: 'Developer', company: 'Alpha Studio', location: null, dates: '2017 - 2020', bullets: ['Built a scheduler.'] },
  { title: 'Developer', company: 'Beta Studio', location: null, dates: '2021 - 2023', bullets: ['Built a compiler.'] },
];
const jobText = jobs.map(x => `${x.title} | ${x.company} | ${x.dates}\n${x.bullets[0]}`).join('\n');
assert(!convert({ experiences: jobs }, jobText).reviewRequired);
assert(convert({ experiences: jobs.map((x, i) => ({ ...x, bullets: jobs[1 - i].bullets })) }, jobText)
  .clauses.filter(c => c.kind === 'exp_bullet').every(c => c.verbatim === false));

// ADV 2: course providers/dates and project descriptions also belong to their item.
const courses = [{ name: 'Pump Maintenance', provider: 'Alpha Academy', date: '2019' },
  { name: 'Turbine Maintenance', provider: 'Beta Academy', date: '2024' }];
const courseText = courses.map(x => `${x.name} | ${x.provider} | ${x.date}`).join('\n');
assert(!convert({ courses }, courseText).reviewRequired);
assert(convert({ courses: courses.map((x, i) => ({ ...x, provider: courses[1 - i].provider, date: courses[1 - i].date })) },
  courseText).reviewRequired);
const projects = [{ name: 'Alpha Project', description: 'Built a pump.' }, { name: 'Beta Project', description: 'Built a turbine.' }];
const projectText = projects.map(x => `${x.name}\n${x.description}`).join('\n');
assert(!convert({ projects }, projectText).reviewRequired);
assert(convert({ projects: projects.map((x, i) => ({ ...x, description: projects[1 - i].description })) }, projectText).reviewRequired);

// ADV 3/4: bidirectional, occurrence-local identifier evidence, including partial endpoints.
for (const [source, altered] of [['F#', 'F'], ['ASP.NET', 'ASP NET'], ['React.js', 'React'], ['Node.js', 'js'], ['1.5', '1']]) {
  assert.equal(copied(source, source), true);
  assert.equal(copied(source, altered), false);
}
assert.equal(copied('Managed 3-7 million USD.\nVersion 3.7', 'Managed 3.7 million USD.', 'summary'), false);
assert.equal(copied('Managed 3-7 million USD.\nManaged 3.7 million USD.', 'Managed 3.7 million USD.', 'summary'), true);
// Identifier and field-boundary evidence must refer to the SAME occurrence.
assert.equal(copied('Assistant to F# Engineer\nF Engineer', 'F# Engineer', 'exp_title'), false);

// ADV 5/6: qualifiers before/after a wrapped credential or another qualified field.
for (const text of ['Diploma\n(pending)', 'Expected:\nDiploma', 'Expected: Diploma']) {
  assert.equal(copied(text, 'Diploma', 'course_name'), false);
  assert.equal(copied(text, text.replace(/\n/g, ' '), 'course_name'), true);
}

// ADV 7: source rows still constrain attribution when a model omits the other item.
const dashRows = jobs.map(x => `${x.title} — ${x.company} — ${x.dates}\n${x.bullets[0]}`).join('\n');
assert(!convert({ experiences: jobs }, dashRows).reviewRequired);
assert(convert({ experiences: [{ ...jobs[0], company: jobs[1].company, bullets: [] }] }, dashRows).reviewRequired);
assert.equal(convert({ experiences: [{ ...jobs[0], bullets: jobs[1].bullets }] }, dashRows)
  .clauses.find(c => c.kind === 'exp_bullet')?.verbatim, false);

// ADV 8: controls are removed before PDF Arabic run reversal as well as token matching.
for (const text of ['مها\u200dرات', 'مها\ufeffرات']) assert.equal(copied(text, 'مهارات'), true);
assert.equal(verbatimMatcher('تا\u2060راهم', true, 'تا\u2060راهم')('مهارات', 'skill').verbatim, true);

// ADV 9: genuine prose association still requires a complete title and known employer.
const proseJob = { ...jobs[0], title: 'Developer', bullets: [] };
assert(!convert({ experiences: [proseJob] }, `Developer at Alpha Studio (${proseJob.dates})`).reviewRequired);
assert(convert({ experiences: [proseJob] }, `Assistant to Developer at Alpha Studio (${proseJob.dates})`).reviewRequired);
assert(convert({ experiences: [proseJob] }, `Developer at Unknown Studio (${proseJob.dates})`).reviewRequired);

// ADV 10: education tuples can also share a physical line; metadata cannot cross tuples.
const inlineSchools = schools.map(x => `${x.degree} | ${x.institution} | ${x.dates}`).join('; ');
assert(!convert({ education: schools.map(x => ({ ...x, notes: [] })) }, inlineSchools).reviewRequired);
assert(convert({ education: schools.map((x, i) => ({ ...x, institution: schools[1 - i].institution, notes: [] })) },
  inlineSchools).reviewRequired);

// ADV 11: validate typographic separators without rewriting the stored contact.
for (const phone of ['+٢٠–١٠٠–٠٠٠–٠٠٠٠', '+20−100−000−0000']) {
  const master = convert({ contact: { ...empty.contact, phone } }, phone);
  assert.deepEqual(master.clauses.filter(c => c.kind === 'phone').map(c => [c.text, c.verbatim]), [[phone, true]]);
}

// ADV 12: adjacent levels need their own language; swapped levels remain unverified.
const languages = [{ name: 'French', level: 'Intermediate' }, { name: 'German', level: 'Advanced' }];
const languageText = 'French Intermediate\nGerman Advanced';
assert(!convert({ languages }, languageText, true).reviewRequired);
assert(convert({ languages: languages.map((x, i) => ({ ...x, level: languages[1 - i].level })) }, languageText, true).reviewRequired);
console.log('✓ extraction provenance classes: dependent fields, omitted rows, local identifiers, qualifiers and genuine layouts');
