import './sanad-test-guard';
import assert from 'node:assert/strict';
import { ProfileSchema } from '../cv-v2/schema/profile';
import { DocumentSchema } from '../cv-v2/schema/document';
import { masterToCvV2, maxPagesFor, printedFields, MASTER_PRESET } from '../sanad/cv/render-master';
import { buildSanadCvHtml, stripHarakat } from '../sanad/cv/render-pdf';
import { fixtureMaster } from './sanad-cv-helpers';
import type { MasterCv } from '../sanad/cv/types';
import { buildCvHtml } from '../cv-v2/render/build-cv-html';
import { normalizeVerbatim } from '../sanad/cv/verbatim';

const nowMs = Date.parse('2026-11-23T12:00:00Z');
const atPath = (root: unknown, path: string): unknown => path.split('.').reduce<unknown>((value, key) =>
  (value as Record<string, unknown>)[key], root);

async function main() {
  // Sanad prints Arabic without harakat (tanween/shadda split words in production text layers, 2026-11-30).
  assert.equal(stripHarakat('مؤسسًا ورئيسًا ودُكّانة 250 جنيهًا'), 'مؤسسا ورئيسا ودكانة 250 جنيها');
  assert.equal(stripHarakat('Kashier, Meta Ads Manager'), 'Kashier, Meta Ads Manager');
  for (let i = 0; i < 5; i++) {
    const master = await fixtureMaster(i);
    for (const lang of ['ar', 'en'] as const) {
      const { profile, document } = masterToCvV2(master, { lang, years: null });
      assert(ProfileSchema.safeParse(profile).success); assert(DocumentSchema.safeParse(document).success);
      assert.deepEqual(profile.experiences.map(x => x.id), master.sections.experiences.map(x => x.id));
      assert.equal(document.preset, MASTER_PRESET); assert.equal(document.layout, 'single-column');
      assert.equal(document.language, lang); assert.equal(profile.photoUrl, ''); assert.deepEqual(profile.references, []);
      const name = master.clauses.find(c => c.id === master.sections.name)!;
      assert.equal(profile.fullName[lang], name.text); assert.equal(profile.fullName[lang === 'ar' ? 'en' : 'ar'], '');
      for (const [index, exp] of master.sections.experiences.entries()) {
        const title = master.clauses.find(c => c.id === exp.title)!;
        assert.equal(profile.experiences[index].jobTitle[lang], title.text);
        const mapped = profile.experiences[index];
        assert.equal(mapped.startDate, '', 'avoid renderer date rephrasing/tenure');
        assert.equal(mapped.endDate, ''); assert.equal(mapped.isCurrent, false);
        assert.equal(mapped.company[lang], [exp.company, exp.location, exp.dates].filter(id => id !== null)
          .map(id => master.clauses.find(c => c.id === id)!.text).join(' • '));
        assert.deepEqual(mapped.responsibilities.map(b => b[lang]), exp.bullets.map(id => master.clauses.find(c => c.id === id)!.text));
      }
      assert.deepEqual(document.profile, profile);
      // Skills print as one plain-text paragraph (no pills that clip); links keep their own custom block.
      assert.equal(document.blocks.filter(b => b.type === 'custom-text').length, (master.sections.contact.links.length ? 1 : 0) + 1);
      assert(!document.blocks.some(b => b.type === 'skills'), 'no pill skills block');
      const skills = document.blocks.find(b => b.id === 'master-skills')!;
      assert.equal(skills.customContent?.[lang], master.sections.skills.map(id => master.clauses.find(c => c.id === id)!.text).join(lang === 'ar' ? '، ' : ', '));
      assert(document.blocks.some(b => b.type === 'education'), 'mixed education keeps the standard item layout');
      const fields = printedFields(master, master.sections, lang);
      assert.equal(new Set(fields.map(f => f.path)).size, fields.length);
      assert.deepEqual(new Set(fields.flatMap(f => f.clauseIds)), new Set(master.clauses.map(c => c.id)), 'all clauses mapped');
      for (const entry of fields) {
        const expected = entry.clauseIds.map(id => master.clauses.find(c => c.id === id)!.text).join(entry.separator);
        assert.equal(atPath({ profile, document }, entry.path), expected, entry.path);
      }
      for (const [index, edu] of master.sections.education.entries()) {
        const mapped = profile.education[index];
        assert.equal(mapped.institution[lang], [edu.institution, edu.dates].filter(id => id !== null)
          .map(id => master.clauses.find(c => c.id === id)!.text).join(' • '));
        assert.equal(mapped.description[lang], edu.notes.map(id => master.clauses.find(c => c.id === id)!.text).join('\n'));
      }
      const html = await buildCvHtml({ profile, document, language: lang, atsMode: true, watermark: false });
      const visible = normalizeVerbatim(html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, ' ')
        .replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"'));
      for (const clause of master.clauses) assert(visible.includes(normalizeVerbatim(clause.text)), `missing ${clause.id} in ${lang} HTML`);
      const shellHtml = await buildSanadCvHtml({ profile, document, language: lang });
      assert(shellHtml.includes(`direction: ${lang === 'ar' ? 'rtl' : 'ltr'} !important;\n  unicode-bidi: isolate !important;`));
      const skillsMatch = shellHtml.match(/<div data-block-id="master-skills"[\s\S]*?<\/div><\/div>/);
      assert(skillsMatch, `missing master-skills block in ${lang} shell HTML`);
      for (const skill of profile.skills) {
        const text = stripHarakat(skill.name[lang] || skill.name.ar || skill.name.en);
        assert(skillsMatch[0].includes(`>${text}</bdi>`), `skill ${text} not isolated in ${lang} shell HTML`);
      }
    }
  }
  const master = await fixtureMaster();
  const explicit: [number | null, 1 | 2][] = [[0, 1], [3, 1], [5, 1], [5.01, 2], [8, 2], [null, 2]];
  for (const [years, expected] of explicit) assert.equal(maxPagesFor(years, master, nowMs), expected);
  const spans = (ranges: [string | null, string | null][]): MasterCv => ({ ...master, sections: { ...master.sections,
    experiences: ranges.map(([start, end], i) => ({ ...master.sections.experiences[0], id: `x${i + 1}`,
      start: start as MasterCv['sections']['experiences'][number]['start'], end: end as MasterCv['sections']['experiences'][number]['end'] })) } });
  assert.equal(maxPagesFor(null, spans([]), nowMs), 1); assert.equal(maxPagesFor(null, spans([[null, null]]), nowMs), 1);
  assert.equal(maxPagesFor(null, spans([['2019-01', '2024-01']]), nowMs), 1);
  assert.equal(maxPagesFor(null, spans([['2019-01', '2024-02']]), nowMs), 2);
  assert.equal(maxPagesFor(null, spans([['2019-01', '2022-01'], ['2020-01', '2024-01']]), nowMs), 1);
  assert.equal(maxPagesFor(null, spans([['2010-00', '2013-00'], ['2015-00', '2018-00']]), nowMs), 2);
  assert.equal(maxPagesFor(null, spans([['2000-01', 'present']]), nowMs), 2);
  assert.equal(maxPagesFor(null, spans([['2099-01', 'present']]), nowMs), 1);
  assert.equal(maxPagesFor(null, spans([['2021-11', 'present']]), Date.parse('2026-11-01T00:00:00Z')), 1);
  assert.equal(maxPagesFor(null, spans([['2021-11', 'present']]), Date.parse('2026-12-01T00:00:00Z')), 2);
  const selected = structuredClone(master.sections); selected.summary.reverse(); selected.experiences.reverse();
  const summary = printedFields(master, selected, 'en').find(f => f.path === 'profile.summary.en')!;
  assert.deepEqual(summary.clauseIds, selected.summary);
  const role = printedFields(master, selected, 'en').find(f => f.path === 'profile.experiences.0.company.en')!;
  assert.deepEqual(role.clauseIds, [selected.experiences[0].company, selected.experiences[0].location, selected.experiences[0].dates]);
  console.log('✓ 10 fixture mappings: exact printed-field provenance, complete mixed fields, non-bullet dates and deterministic page budgets');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
