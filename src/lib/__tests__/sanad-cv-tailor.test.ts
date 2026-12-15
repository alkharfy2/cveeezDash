import './sanad-test-guard';
import assert from 'node:assert/strict';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { buildJobBrief, type JobBrief } from '../sanad/cv/job-brief';
import { tailorFromMaster, targetLanguage, trimForPages, experienceRecency } from '../sanad/cv/tailor-code';
import { clauseNeedsTranslation } from '../sanad/cv/clause-language';
import { clauseRelevance, selectedClauseIds, termHit } from '../sanad/cv/job-vocabulary';
import { jobCoverage } from '../sanad/cv/coverage';
import { printedFields, selectionToCvV2, printedFieldText } from '../sanad/cv/selection-to-cv';
import { maxPagesFor } from '../sanad/cv/render-master';
import { computeAtsScore } from '../cv-v2/ats-score';
import { fakeProvider } from '../sanad/llm/fake';
import { fixtureMaster } from './sanad-cv-helpers';
import { memoryBriefDb } from './sanad-cv-brief-helpers';
import { rawText } from '../sanad/qa/correction-corpus';
import { masterFromRaw } from '../sanad/cv/extract-master';
import { finishMaster } from '../sanad/cv/master';
import { buildCvHtml } from '../cv-v2/render/build-cv-html';

const atPath = (root: unknown, path: string) => path.split('.').reduce<unknown>((v, key) => (v as Record<string, unknown>)[key], root);
async function briefs() {
  const mem = memoryBriefDb();
  return Promise.all(JOB_POST_FIXTURES.map(f => {
    mem.put(`sanad_postings/${f.id}`, { ...f });
    return buildJobBrief({ db: mem.db, providers: [fakeProvider(f.golden)] }, f.id, { nowMs: 100 });
  }));
}
async function main() {
  const posts = await briefs();
  for (let index = 0; index < MASTER_CV_FIXTURES.length; index++) {
    const master = await fixtureMaster(index), original = structuredClone(master);
    for (const brief of posts) {
      const opts = { years: MASTER_CV_FIXTURES[index].years }, selection = tailorFromMaster(master, brief, opts);
      assert.deepEqual(selection, tailorFromMaster(master, brief, opts)); assert.deepEqual(master, original);
      const ids = selectedClauseIds(selection.sections), byId = new Map(master.clauses.map(c => [c.id, c]));
      assert(ids.every(id => byId.has(id)), 'every selected id exists in the master');
      const masterTexts = new Set(master.clauses.map(c => c.text));
      assert(ids.every(id => masterTexts.has(byId.get(id)!.text)), 'no text added');
      assert.deepEqual(selection.sections.experiences.map(x => x.id), master.sections.experiences.map(x => x.id));
      assert.equal(selection.sections.name, master.sections.name); assert.deepEqual(selection.sections.contact, master.sections.contact);
      assert.deepEqual(selection.sections.education, master.sections.education); assert.deepEqual(selection.sections.languages, master.sections.languages);
      const recent = new Set(experienceRecency(master.sections).slice(0, 2));
      for (const exp of selection.sections.experiences) {
        const source = master.sections.experiences.find(x => x.id === exp.id)!;
        const expected = [...source.bullets].sort((a, b) => selection.relevance[b] - selection.relevance[a]);
        assert.deepEqual(exp.bullets, expected.slice(0, recent.has(exp.id) ? 6 : 3));
      }
      assert(selection.sections.summary.length <= 3); assert(selection.sections.skills.length <= 20); assert(selection.sections.courses.length <= 8);
      assert.deepEqual(selection.needsTranslation, master.clauses.filter(c => ids.includes(c.id) && clauseNeedsTranslation(c, selection.lang)).map(c => c.id));
      const before = jobCoverage(master, master.sections, brief), after = jobCoverage(master, selection.sections, brief);
      assert(after.pct >= before.pct, `fixture coverage decreased: ${index}/${brief.postingId}`);
      if (brief.postingId === 'unrelated') assert.equal(after.pct, 0);
      assert(after.ats >= 0 && after.ats <= 100);
      const mapped = selectionToCvV2(master, selection.sections, selection.lang,
        { certificationsBeforeEducation: selection.certificationsBeforeEducation });
      assert.equal(after.ats, computeAtsScore(mapped.profile, mapped.document, { jd: { matched: after.matched, missing: after.missing } }).total);
      assert.deepEqual(mapped.profile.skills.map(x => x.id), selection.sections.skills);
      assert.deepEqual(mapped.profile.certifications.map(x => x.id), selection.sections.certifications.map(x => x.id));
      assert.deepEqual(mapped.profile.experiences.map(x => x.responsibilities.map(b => b[selection.lang])),
        selection.sections.experiences.map(x => x.bullets.map(id => byId.get(id)!.text)));
      const fields = printedFields(master, selection.sections, selection.lang,
        { certificationsBeforeEducation: selection.certificationsBeforeEducation });
      assert.deepEqual(new Set(fields.flatMap(f => f.clauseIds)), new Set(ids));
      for (const f of fields) assert.equal(atPath(mapped, f.path), printedFieldText(f, id => byId.get(id)!.text));
      const changed = structuredClone(master); changed.clauses[0].text += ' Updated'; finishMaster(changed);
      assert.notEqual(selection.hash, tailorFromMaster(changed, brief, opts).hash);
      assert.notEqual(selection.hash, tailorFromMaster(master, { ...brief, textHash: 'f'.repeat(64) }, opts).hash);
    }
  }
  const master = await fixtureMaster(), brief = posts[0];
  for (const [postLang, masterLang, expected] of [
    ['en', 'ar', 'en'], ['ar', 'ar', 'ar'], ['ar', 'mixed', 'ar'], ['ar', 'en', 'en'],
    ['mixed', 'ar', 'ar'], ['mixed', 'en', 'en'], ['mixed', 'mixed', 'en'], ['en', 'mixed', 'en'],
  ] as const) assert.equal(targetLanguage({ ...master, lang: masterLang }, { ...brief, language: postLang }), expected);
  assert.equal(termHit('AutoCAD', 'cad'), false);
  assert.equal(clauseRelevance('AutoCAD Site Engineer concrete', { ...brief,
    keywords: { skillIds: ['autocad'], certificateIds: [], roleTerms: ['site engineer'], terms: ['concrete'] } }), 6);
  const selected = tailorFromMaster(master, brief, { years: 6 });
  assert.equal(selected.sections.headline, master.sections.experiences[0].title, 'most recent own title wins a tie');
  assert.equal(tailorFromMaster(master, { ...brief, title: 'Civil Engineer', keywords: { ...brief.keywords, roleTerms: ['civil engineer'] } }, { years: 6 }).sections.headline,
    master.sections.headline, 'original headline wins a tie');

  // Stress caps, stable ties, recency independent of source order, matched-first partition and trim safety.
  const raw = structuredClone(MASTER_CV_FIXTURES[0].golden);
  raw.summary = ['Unrelated first.', 'AutoCAD first summary.', 'AutoCAD second summary.', 'Other summary.'];
  raw.skills = ['Unrelated first', ...Array.from({ length: 23 }, (_, i) => `Other skill ${i}`), 'AutoCAD', 'Microsoft Excel'];
  raw.experiences = ['2010 - 2011', '2024 - 2025', '2020 - 2021', '2014 - 2015'].map((dates, i) => ({
    title: 'Site Engineer', company: `Fictional company ${i}`, dates, location: null,
    bullets: ['Unrelated first bullet.', 'AutoCAD first bullet.', 'AutoCAD second bullet.', 'Unrelated second bullet.',
      'Concrete first bullet.', 'Other third bullet.', 'Other fourth bullet.', 'Other fifth bullet.'] }));
  raw.courses = Array.from({ length: 10 }, (_, i) => ({ name: i === 9 ? 'AutoCAD' : `Other course ${i}`, provider: 'Training academy', date: '2020' }));
  raw.activities = Array.from({ length: 10 }, (_, i) => ({ name: i === 9 ? 'AutoCAD student club' : `Synthetic activity ${i}`,
    organization: `Imaginary club ${i}`, date: '2023' }));
  raw.certifications = [{ name: 'Other certificate', issuer: null, date: null }, { name: 'PMP', issuer: null, date: null }];
  const result = masterFromRaw(raw, master.source, rawText(raw), true); assert(result.ok);
  const stress = result.master;
  const certBrief: JobBrief = { ...brief, keywords: { ...brief.keywords, certificateIds: ['pmp'] } };
  let trim = tailorFromMaster(stress, certBrief, { years: 2 });
  assert.equal(trim.years, 2); assert.equal(maxPagesFor(trim.years ?? null, stress, 0), 1);
  assert.equal(trim.sections.experiences.find(x => x.id === 'x1')!.bullets.length, 3); assert.equal(trim.sections.experiences.find(x => x.id === 'x2')!.bullets.length, 6);
  assert.equal(trim.sections.experiences.find(x => x.id === 'x3')!.bullets.length, 6); assert.equal(trim.sections.experiences.find(x => x.id === 'x4')!.bullets.length, 3);
  assert.equal(trim.sections.headline, stress.sections.experiences.find(x => x.id === 'x2')!.title, 'date recency wins despite source order');
  assert.equal(trim.sections.summary.length, 3); assert.equal(trim.sections.skills.length, 20); assert.equal(trim.sections.courses.length, 8);
  const text = (id: string) => stress.clauses.find(c => c.id === id)!.text;
  assert.deepEqual(trim.sections.skills.slice(0, 2).map(text), ['AutoCAD', 'Microsoft Excel']);
  assert.equal(text(trim.sections.courses[0].name), 'AutoCAD'); assert.equal(text(trim.sections.certifications[0].name), 'PMP');
  assert.equal(trim.sections.activities.length, 8);
  assert.deepEqual(trim.sections.activities.map(x => x.id), ['a10', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
  for (const activity of stress.sections.activities.filter(x => !trim.sections.activities.some(s => s.id === x.id)))
    for (const id of [activity.name, activity.organization, activity.date])
      assert(trim.dropped.some(d => d.clauseId === id && d.reason === 'cap'));
  assert.deepEqual(stress.sections.activities.map(x => x.id), Array.from({ length: 10 }, (_, i) => `a${i + 1}`), 'master activity order immutable');
  assert(trim.dropped.length > 0); assert(trim.dropped.every(d => d.reason === 'cap' && !selectedClauseIds(trim.sections).includes(d.clauseId)));
  assert.deepEqual(trim.sections.experiences.find(x => x.id === 'x1')!.bullets.slice(0, 2).map(text), ['AutoCAD first bullet.', 'AutoCAD second bullet.']);
  const mapped = selectionToCvV2(stress, trim.sections, trim.lang, { certificationsBeforeEducation: trim.certificationsBeforeEducation });
  assert(trim.certificationsBeforeEducation);
  assert(mapped.document.blocks.find(b => b.type === 'certifications')!.order < mapped.document.blocks.find(b => b.type === 'education')!.order);
  const html = await buildCvHtml({ ...mapped, language: trim.lang, atsMode: true, watermark: false });
  assert(html.indexOf('PMP') < html.indexOf('Bachelor of Engineering'), 'renderer respects certification block order');
  const noCert = tailorFromMaster(stress, brief, { years: 8 }); assert.equal(noCert.certificationsBeforeEducation, false);
  const defaultMap = selectionToCvV2(stress, noCert.sections, noCert.lang);
  assert(defaultMap.document.blocks.find(b => b.type === 'certifications')!.order > defaultMap.document.blocks.find(b => b.type === 'education')!.order);
  const safe = structuredClone(trim.sections), order = ['x1', 'x4', 'x3', 'x2'];
  for (const field of printedFields(stress, trim.sections, trim.lang, { certificationsBeforeEducation: true }))
    assert.equal(atPath(mapped, field.path), printedFieldText(field, text));
  for (const expId of order) {
    while (trim.sections.experiences.find(x => x.id === expId)!.bullets.length > 1) {
      const old = structuredClone(trim), exp = old.sections.experiences.find(x => x.id === expId)!;
      const min = Math.min(...exp.bullets.map(id => old.relevance[id]));
      const next = trimForPages(trim, stress, 'one_step'), dropped = next.dropped.at(-1)!;
      assert.equal(dropped.reason, 'page_budget'); assert(exp.bullets.includes(dropped.clauseId));
      assert.equal(old.relevance[dropped.clauseId], min); assert.deepEqual(trim, old, 'trim does not mutate');
      assert.notEqual(next.hash, trim.hash); trim = next;
    }
  }
  assert(trim.sections.experiences.every(x => x.bullets.length === 1));
  assert.deepEqual(trimForPages(trim, stress, 'one_step'), trim, 'no removable bullet is a no-op');
  for (const key of ['headline', 'name', 'contact', 'education', 'languages', 'activities'] as const) assert.deepEqual(trim.sections[key], safe[key]);
  assert.deepEqual(trim.sections.experiences.map(x => x.id), safe.experiences.map(x => x.id));
  assert.throws(() => trimForPages({ ...trim, masterHash: '0'.repeat(64) }, stress, 'one_step'), /Stale/);
  // Hard caps and literal vocabulary coverage cannot be globally monotonic: report the true loss.
  const many = structuredClone(raw);
  many.skills = Array.from({ length: 21 }, (_, i) => `Topic${String.fromCharCode(65 + i)}`);
  const manyResult = masterFromRaw(many, master.source, rawText(many), true); assert(manyResult.ok);
  const manyBrief: JobBrief = { ...brief, title: many.skills.join(' '), roleIds: [], keywords: {
    skillIds: [], certificateIds: [], roleTerms: [], terms: many.skills.map(s => s.toLowerCase()) } };
  const capped = tailorFromMaster(manyResult.master, manyBrief, { years: 6 });
  assert.equal(jobCoverage(manyResult.master, manyResult.master.sections, manyBrief).pct, 100);
  assert(jobCoverage(manyResult.master, capped.sections, manyBrief).pct < 100, 'coverage must not pretend dropped text remains');
  console.log('✓ 40 fixture pairs: copy-only IDs/text, coverage, provenance, language, stable ranking, caps, headline, hash and page trim rules');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
