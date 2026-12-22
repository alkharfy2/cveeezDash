import './sanad-test-guard';
import assert from 'node:assert/strict';
import { groupSkills, skillGroupOf, SKILL_GROUP_LABELS } from '../sanad/cv/skill-groups';
import { presetLabels } from '../sanad/cv/labels';
import { printedFields, printedFieldText, selectionToCvV2 } from '../sanad/cv/selection-to-cv';
import { fixtureMaster } from './sanad-cv-helpers';

// Owner 4-أ (Dec 21): skills print as labelled groups chosen by code; texts verbatim, each once.
const table: [string, 'software' | 'technical' | 'soft'][] = [
  ['AutoCAD', 'software'], ['Revit', 'software'], ['Primavera P6', 'software'], ['MS Project', 'software'], ['Excel', 'software'],
  ['Word', 'software'], ['ETABS', 'software'], ['SAP2000', 'software'], ['SAFE', 'software'], ['Power BI', 'software'],
  ['Odoo', 'software'], ['QuickBooks', 'software'], ['Python', 'software'], ['Microsoft Office', 'software'],
  ['أوتوكاد', 'software'], ['إكسل', 'software'],
  ['Quantity Surveying', 'technical'], ['Site Supervision', 'technical'], ['Shop Drawings', 'technical'], ['IFRS', 'technical'],
  ['Cost control', 'technical'], ['HVAC design', 'technical'], ['Access control systems', 'technical'], ['Safety management', 'technical'],
  ['حصر الكميات', 'technical'], ['الإشراف على التنفيذ', 'technical'],
  ['Communication', 'soft'], ['Teamwork', 'soft'], ['Leadership', 'soft'], ['Problem solving', 'soft'], ['Time management', 'soft'],
  ['العمل ضمن فريق', 'soft'], ['مهارات التواصل', 'soft'], ['القيادة', 'soft'],
];
for (const [text, kind] of table) assert.equal(skillGroupOf(text), kind, text);

const items = ['Quantity Surveying', 'AutoCAD', 'Communication', 'Revit', 'Site Supervision', 'AutoCAD'].map((text, i) => ({ id: `s${i}`, text }));
assert.deepEqual(groupSkills(items), [
  { kind: 'software', ids: ['s1', 's3', 's5'] }, { kind: 'technical', ids: ['s0', 's4'] }, { kind: 'soft', ids: ['s2'] }]);
assert.deepEqual(groupSkills([...items, items[0]]).flatMap(g => g.ids).sort(), items.map(i => i.id).sort(), 'each id once');
assert.deepEqual(groupSkills([]), []);
for (const lang of ['ar', 'en'] as const)
  for (const label of Object.values(SKILL_GROUP_LABELS)) assert(presetLabels(lang).includes(label[lang]), `${lang} ${label[lang]} is a generated label`);

async function main(): Promise<void> {
  const master = await fixtureMaster();
  const text = (id: string) => master.clauses.find(c => c.id === id)!.text;
  const groups = groupSkills(master.sections.skills.map(id => ({ id, text: text(id) })));
  assert(groups.length > 1, 'fixture spans several groups');
  for (const lang of ['en', 'ar'] as const) {
    const sep = lang === 'ar' ? '، ' : ', ';
    const { document } = selectionToCvV2(master, master.sections, lang);
    const block = document.blocks.find(b => b.id === 'master-skills')!;
    assert.equal(block.customContent?.[lang], groups.map(g => `${SKILL_GROUP_LABELS[g.kind][lang]} ${g.ids.map(text).join(sep)}`).join('\n'));
    const field = printedFields(master, master.sections, lang).find(f => f.labels)!;
    assert.equal(printedFieldText(field, text), block.customContent?.[lang], 'manifest = printed text');
    assert.deepEqual([...field.clauseIds].sort(), [...master.sections.skills].sort(), 'every skill in the manifest once');
    // A selection whose skills fall in one group prints today's plain line, no label.
    const one = { ...master.sections, skills: groups[0].ids };
    const plain = selectionToCvV2(master, one, lang).document.blocks.find(b => b.id === 'master-skills')!;
    assert.equal(plain.customContent?.[lang], groups[0].ids.map(text).join(sep));
    assert(!printedFields(master, one, lang).some(f => f.labels));
  }
  console.log('✓ skill groups: deterministic table, each skill once, generated labels, one group → plain line');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
