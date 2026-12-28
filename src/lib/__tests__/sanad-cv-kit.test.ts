import './sanad-test-guard';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { composeKit, kitCaptionAr, kitMessageAr } from '../sanad/cv/kit';
import { composeEmail, compositionLanguage, usableClause } from '../sanad/cv/email';
import { finishMaster } from '../sanad/cv/master';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { validateComposed } from '../sanad/cv/validate';
import { wordCount } from '../sanad/cv/segments';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import type { FunnelServices } from '../sanad/funnel/types';
import type { Summary } from '../sanad/daily/types';

let outputs = 0;
const captionUrl = `https://example.test/apply?token=${'a'.repeat(700)}`;
const caption = kitCaptionAr({ title: 'Role '.repeat(300), employerLabel: 'Employer '.repeat(200), applyUrl: captionUrl }, 7);
assert(caption.length <= 900); assert(caption.includes(captionUrl)); assert(caption.includes('«قدّمت 7»'));
console.log('kit document caption preserves complete apply URL within WhatsApp limits');
test('2000-character apply URL keeps the summary and starts the cover text', async () => {
  const prefix = 'https://example.test/apply?token=', applyUrl = prefix + 'a'.repeat(2000 - prefix.length);
  assert.equal(applyUrl.length, 2000);
  const kit = { n: 7, applicationId: 'synthetic-kit_v1', allocId: 'synthetic-kit', fileId: 'synthetic-pdf',
    title: 'Synthetic role', employerLabel: 'Synthetic employer', contentHash: 'synthetic-hash', coverText: 'Synthetic cover', applyUrl };
  const caption = kitCaptionAr(kit, kit.n);
  assert(caption.length <= 900); assert(caption.includes(kit.title)); assert(caption.includes(kit.employerLabel));
  assert(caption.includes('دومين لينك التقديم: example.test'));
  assert(caption.includes('لما تقدّم ابعتلي «قدّمت 7»')); assert(!caption.includes('https://'));
  const state = initialFunnelState({ nowMs: 1, synthetic: true });
  state.stage = 'active'; state.paid = { activationId: 'synthetic', by: 'test', atMs: 1 };
  state.consent = { version: 'test', atMs: 1, inboundId: 'synthetic', reply: '1' };
  const summary: Summary = { convId: 'synthetic', subjectId: 'synthetic', ymd: '2026-11-23', createdAtMs: 1,
    status: 'built', sent: [], unanswered: 0, kits: [kit], weekly: null, extras: [], offers: [] };
  const unexpected = (): never => { throw new Error('Summary called an unrelated service'); };
  const services: FunnelServices = { summary: async () => summary,
    buildMaster: unexpected, correctMaster: unexpected, approveMaster: unexpected, masterApproved: unexpected,
    recordForward: unexpected, previewAvailability: unexpected, claimExtraction: unexpected, releaseExtraction: unexpected,
    transcribe: unexpected, extractCv: unexpected, applyCorrection: unexpected, buildPreview: unexpected,
    markPreviewUsed: unexpected, priceTextAr: unexpected, moderatorActive: unexpected, profileId: unexpected };
  const result = await step(state, { kind: 'summary', summaryId: 'synthetic', atMs: 2 }, services);
  assert.equal(result.replies.length, 3);
  const document = result.replies[1], cover = result.replies[2];
  assert(document.kind === 'document'); assert.equal(document.caption, caption);
  assert(cover.kind === 'text'); assert(cover.text.startsWith(`${applyUrl}\n`)); assert(cover.text.includes(kit.coverText));
  assert.equal(cover.kitApplicationId, kit.applicationId);
});

test('kits remind customers to check requested fields for parsed and unparsed briefs', () => {
  for (const parseOk of [true, false]) {
    const master = validationMaster(), brief = { ...validationBrief(), parseOk };
    const { cover } = composeKit({ master, brief, selection: tailorFromMaster(master, brief, { years: 5 }),
      years: 5, variantSeed: 'kit-instructions' });
    const applyUrl = 'https://careers.example.test:8443/apply?role=123#form';
    const message = kitMessageAr({ kit: { cover, applyUrl } }, 1);
    assert(message.includes('\nراجع شروط الإعلان قبل ما تقدّم؛ ممكن يكون طالب بيانات أو عنوان معيّن.\n'));
    assert(message.includes(`دومين لينك التقديم: careers.example.test\n${applyUrl}\n`));
    assert(message.endsWith(cover.text));
    assert(!message.includes('لينك مختصر'));
  }
});

test('known shorteners show their hostname and a concealed-destination caution without changing the URL', () => {
  const cover = { segments: [], text: '' };
  for (const host of ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'cutt.ly', 'rb.gy', 'is.gd', 'ow.ly', 'shorturl.at', 'www.BIT.ly']) {
    for (const tokenLength of [10, 700, 2000]) {
      const applyUrl = `https://${host}/apply?token=${'a'.repeat(tokenLength)}`;
      const message = kitMessageAr({ kit: { cover, applyUrl } }, 2);
      const caption = kitCaptionAr({ title: 'Role '.repeat(300), employerLabel: 'Employer '.repeat(200), applyUrl }, 2);
      for (const rendered of [message, caption]) {
        assert(rendered.includes(`دومين لينك التقديم: ${host.toLowerCase()}\n`));
        assert(rendered.includes('خد بالك: ده لينك مختصر بيخفي الموقع النهائي؛ اتأكد منه قبل ما تبعت بياناتك.'));
      }
      assert(message.includes(`\n${applyUrl}\n`));
      assert(caption.length <= 900);
      if (tokenLength === 10) assert(caption.includes(`\n${applyUrl}\n`));
      else assert(!caption.includes('https://') || caption.includes(`\n${applyUrl}\n`));
    }
  }
  const applyUrl = 'https://bit.ly.example.test/apply';
  assert(!kitMessageAr({ kit: { cover, applyUrl } }, 2).includes('لينك مختصر'));
});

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
  assert.equal(message.split('\n\n')[0].split('\n').length, 6);
  assert(!message.includes('careers@example.com'));
}
assert(outputs > 0);
test('a CV approved without a name gets its kit; a name in the wrong script still does not', () => {
  let kits = 0, stopped = 0;
  for (let j = 0; j < JOB_POST_FIXTURES.length; j++) for (let i = 0; i < MASTER_CV_FIXTURES.length; i++) {
    const brief = validationBrief(j), named = validationMaster(i), nameless = structuredClone(named);
    const nameId = nameless.sections.name;
    if (!nameId) continue;
    const said = nameless.clauses.find(c => c.id === nameId)!.text;
    nameless.sections.name = null;
    nameless.clauses = nameless.clauses.filter(c => c.id !== nameId);
    finishMaster(nameless);
    const selection = tailorFromMaster(nameless, brief, { years: 5 });
    const args = { master: nameless, brief, selection, years: 5, variantSeed: 'no-name' };
    const { cover } = composeKit(args); kits++;
    assert(!cover.text.includes(said)); assert(!cover.segments.some(s => s.kind === 'clause' && s.clauseId === nameId));
    assert(!/undefined|null|\n{3}/.test(cover.text), cover.text);
    assert(validateComposed({ composed: cover, master: nameless, selection, brief,
      postText: `${brief.title}\n${brief.employerName ?? ''}\n${JOB_POST_FIXTURES[j].description}`, answers: {}, years: 5 }).ok);
    // An email signs with a name, so it still waits for one.
    assert.deepEqual(composeEmail({ ...args, answers: {} }), { blocked: 'no_name' });
    if (!usableClause(named.clauses.find(c => c.id === nameId)!, compositionLanguage(brief))) {
      assert.throws(() => composeKit({ ...args, master: named, selection: tailorFromMaster(named, brief, { years: 5 }) }), /Kit name unavailable/); stopped++;
    }
  }
  assert(kits > 0 && stopped > 0);
});
const dirty = { segments: [{ kind: 'job' as const, field: 'employer' as const, text: 'Acme hr@example.com +20 111 222 3333' }], text: 'Acme hr@example.com +20 111 222 3333' };
const message = kitMessageAr({ title: 'Role hr@example.com', kit: { cover: dirty, applyUrl: 'https://example.com/apply' } }, 2);
assert(!message.includes('hr@example.com')); assert(!message.includes('111 222'));
assert.throws(() => kitMessageAr({ kit: null }, 1));
const master = validationMaster(), brief = { ...validationBrief(3), title: 'word '.repeat(100) };
assert.throws(() => composeKit({ master, brief, selection: tailorFromMaster(master, brief, { years: 5 }), years: 5, variantSeed: 'long' }));
console.log(`✓ ${outputs} validated kit covers, word limits, customer instructions and contact filtering`);
