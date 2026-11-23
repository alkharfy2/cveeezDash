import './sanad-test-guard';
import assert from 'node:assert/strict';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { composeKit, kitMessageAr } from '../sanad/cv/kit';
import { compositionLanguage, usableClause } from '../sanad/cv/email';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { validateComposed } from '../sanad/cv/validate';
import { wordCount } from '../sanad/cv/segments';

let outputs = 0;
for (let i = 0; i < MASTER_CV_FIXTURES.length; i++) for (let j = 0; j < JOB_POST_FIXTURES.length; j++) {
  const master = validationMaster(i), brief = validationBrief(j), selection = tailorFromMaster(master, brief, { years: 5 });
  const args = { master, brief, selection, years: 5, variantSeed: 'kit-fixture' };
  if (!usableClause(master.clauses.find(c => c.id === master.sections.name)!, compositionLanguage(brief))) {
    assert.throws(() => composeKit(args)); continue;
  }
  const { cover } = composeKit(args); outputs++; assert(wordCount(cover.text) <= 80);
  assert(validateComposed({ composed: cover, master, selection, brief,
    postText: `${brief.title}\n${brief.employerName ?? ''}\n${JOB_POST_FIXTURES[j].description}`, answers: {}, years: 5 }).ok);
  const applyUrl = 'https://example.com/apply';
  const message = kitMessageAr({ kit: { cover, applyUrl } }, 7);
  assert(message.includes(applyUrl)); assert(message.includes('«قدّمت 7»'));
  assert.equal(message.split('\n\n')[0].split('\n').length, 4);
  assert(!message.includes('careers@example.com'));
}
assert(outputs > 0);
const dirty = { segments: [{ kind: 'job' as const, field: 'employer' as const, text: 'Acme hr@example.com +20 111 222 3333' }], text: 'Acme hr@example.com +20 111 222 3333' };
const message = kitMessageAr({ title: 'Role hr@example.com', kit: { cover: dirty, applyUrl: 'https://example.com/apply' } }, 2);
assert(!message.includes('hr@example.com')); assert(!message.includes('111 222'));
assert.throws(() => kitMessageAr({ kit: null }, 1));
const master = validationMaster(), brief = { ...validationBrief(3), title: 'word '.repeat(100) };
assert.throws(() => composeKit({ master, brief, selection: tailorFromMaster(master, brief, { years: 5 }), years: 5, variantSeed: 'long' }));
console.log(`✓ ${outputs} validated kit covers, word limits, customer instructions and contact filtering`);
