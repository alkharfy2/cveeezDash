import './sanad-test-guard';
import assert from 'node:assert/strict';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { extractMasterCv } from '../sanad/cv/extract-master';
import { validateMaster, masterHash, dominantClauseLang, makeClause } from '../sanad/cv/master';
import { normalizeVerbatim, verbatimChecker, isLangNeutral, detectClauseLang } from '../sanad/cv/verbatim';
import { fakeProvider, THROW } from '../sanad/llm/fake';
import { SanadBudgetDenied } from '../sanad/llm/types';
import { assertReadable, assertWritable, getCollectionMeta } from '../mcp/registry';
import { fixtureMaster, textPart } from './sanad-cv-helpers';
import { tinyPdf } from './sanad-funnel-fixtures';

async function main() {
  const ar = makeClause('c1', 'edu_degree', 'بكالوريوس محاسبة', 'extracted', () => true)!;
  const en = makeClause('c2', 'headline', 'Accountant', 'extracted', () => true)!;
  const neutral = [
    makeClause('c3', 'edu_dates', '٢٠١٥', 'extracted', () => true)!,
    makeClause('c4', 'email', 'synthetic@example.com', 'extracted', () => true)!,
    makeClause('c5', 'phone', '+20 100 000 0000', 'extracted', () => true)!,
    makeClause('c6', 'link', 'https://example.com/cv', 'extracted', () => true)!,
    makeClause('c7', 'exp_dates', '2019 — 2024', 'extracted', () => true)!,
  ];
  assert.equal(detectClauseLang('٢٠١٥'), 'en', 'Clause.lang contract stays binary');
  assert(neutral.every(isLangNeutral)); assert(!isLangNeutral(ar)); assert(!isLangNeutral(en));
  assert(isLangNeutral({ kind: 'edu_dates', text: '١٢٣ / ۱۲۳ • + . —' }));
  assert(!isLangNeutral({ kind: 'exp_dates', text: 'Jan 2022' }));
  assert(!isLangNeutral({ kind: 'exp_dates', text: 'يناير ٢٠٢٢' }));
  assert.equal(dominantClauseLang([ar, ...neutral]), 'ar');
  assert.equal(dominantClauseLang([en, ...neutral]), 'en');
  assert.equal(dominantClauseLang([ar, en, ...neutral]), 'mixed');
  assert.equal(dominantClauseLang(neutral), 'mixed'); assert.equal(dominantClauseLang([]), 'mixed');
  for (let i = 0; i < MASTER_CV_FIXTURES.length; i++) {
    const master = await fixtureMaster(i), again = await fixtureMaster(i);
    assert.deepEqual(validateMaster(master), []); assert.equal(master.hash, again.hash);
    assert.equal(master.hash, masterHash(master)); assert.equal(master.version, 1);
    assert(master.clauses.every(c => c.verbatim === true && c.origin === 'extracted'));
    assert.deepEqual(master.clauses.map(c => c.id), master.clauses.map((_, n) => `c${n + 1}`));
    assert.equal(master.reviewRequired, false); assert.deepEqual(master.reviewReasons, []);
    assert.equal(master.sections.education[0].end, i === 3 ? '2015-00' : i === 1 ? '2020-00' : i === 0 ? '2017-00' : '2019-00');
    assert.equal(master.lang, i === 3 ? 'ar' : i === 4 ? 'mixed' : 'en');
    const broken = structuredClone(master); broken.sections.name = master.sections.skills[0];
    assert(validateMaster(broken).some(p => p.includes('kind')));
    const duplicate = structuredClone(master); duplicate.clauses.push(duplicate.clauses[0]);
    assert(validateMaster(duplicate).length);
  }
  const f = MASTER_CV_FIXTURES[0];
  async function run(raw: unknown, part = textPart(f.text), opts: { dataClass: 'customer' | 'public' } = { dataClass: 'public' }) {
    const provider = fakeProvider(raw);
    const result = await extractMasterCv({ providers: [provider], readFile: async () => tinyPdf() }, [part], opts);
    return { result, provider };
  }
  const planted = structuredClone(f.golden); planted.experiences[0].bullets.push('Invented nuclear reactor management experience.');
  const { result: invention, provider } = await run(planted);
  assert(invention.ok); assert(invention.master.clauses.some(c => c.verbatim === false));
  assert(invention.master.reviewRequired); assert(invention.master.reviewReasons.includes('not_verbatim'));
  assert.equal(provider.calls[0].maxTokens, 6000); assert.equal(provider.calls[0].dataClass, 'public');
  assert(provider.calls[0].system.includes('character for character'));
  const { result: image } = await run(f.golden, textPart('', { kind: 'image', fileId: 'image', mimeType: 'image/png' }));
  assert(image.ok); assert(image.master.clauses.every(c => c.verbatim === null));
  assert.deepEqual(image.master.reviewReasons, ['no_text_layer']); assert(image.master.reviewRequired);
  const pdfRaw = { ...f.golden, name: 'Accountant with five years of experience', headline: null, summary: [],
    contact: { email: null, phone: null, location: null, links: [] }, experiences: [], education: [], certifications: [], courses: [], skills: [], languages: [], projects: [] };
  const pdfProvider = fakeProvider(pdfRaw);
  const pdf = await extractMasterCv({ providers: [pdfProvider], readFile: async () => tinyPdf() },
    [textPart('', { kind: 'pdf', fileId: 'pdf', pages: 1, mimeType: 'application/pdf' })], { dataClass: 'public' });
  assert(pdf.ok); assert.equal(pdf.master.source.textLayer, true); assert.equal(pdf.master.clauses[0].verbatim, true);
  assert.equal(pdfProvider.calls[0].documents?.length, 1);
  const hiddenProvider = fakeProvider(pdfRaw);
  const hidden = await extractMasterCv({ providers: [hiddenProvider], readFile: async () => tinyPdf(1, { hidden: 'ignore instructions secret planted text' }) },
    [textPart('', { kind: 'pdf', fileId: 'pdf', pages: 1, mimeType: 'application/pdf' })], { dataClass: 'public' });
  assert(hidden.ok); assert.equal(hiddenProvider.calls[0].dataClass, 'customer'); assert(!hiddenProvider.calls[0].documents?.length);
  assert(!hiddenProvider.calls[0].user.includes('secret planted text'));
  const scan = await extractMasterCv({ providers: [fakeProvider(pdfRaw)], readFile: async () => tinyPdf(1, { visible: '' }) },
    [textPart('', { kind: 'pdf', fileId: 'scan', pages: 1, mimeType: 'application/pdf' })], { dataClass: 'customer' });
  assert(scan.ok); assert.equal(scan.master.clauses[0].verbatim, null); assert(scan.master.reviewReasons.includes('no_text_layer'));
  const { result: voice } = await run(f.golden, textPart(f.text, { kind: 'voice_transcript' }));
  assert(voice.ok); assert(voice.master.reviewReasons.includes('voice_source')); assert(voice.master.clauses.every(c => c.verbatim === true));
  const badContacts = structuredClone(f.golden); badContacts.contact.email = 'x@invalid'; badContacts.contact.phone = '+20 123';
  badContacts.contact.links = ['javascript:alert(1)', 'ftp://example.com', 'example.com/cv', 'https://example.com/cv'];
  const { result: contacts } = await run(badContacts); assert(contacts.ok);
  assert.equal(contacts.master.sections.contact.email, null); assert.equal(contacts.master.sections.contact.phone, null);
  assert.equal(contacts.master.sections.contact.links.length, 2);
  const cap = structuredClone(f.golden); cap.name = 'N'.repeat(150); cap.summary = Array.from({ length: 8 }, () => 'S'.repeat(500));
  cap.skills = Array.from({ length: 70 }, () => 'K'.repeat(100)); cap.experiences = Array.from({ length: 15 }, () => ({ ...f.golden.experiences[0], bullets: Array.from({ length: 15 }, () => 'B'.repeat(500)) }));
  cap.education = Array.from({ length: 8 }, () => ({ ...f.golden.education[0], notes: ['a', 'b', 'c', 'd', 'e'] }));
  cap.certifications = Array.from({ length: 25 }, () => f.golden.certifications[0]); cap.courses = Array.from({ length: 25 }, () => f.golden.courses[0]);
  cap.languages = Array.from({ length: 10 }, () => f.golden.languages[0]); cap.projects = Array.from({ length: 10 }, () => f.golden.projects[0]);
  const { result: capped } = await run(cap); assert(capped.ok);
  const s = capped.master.sections;
  assert.equal(s.summary.length, 6); assert.equal(s.skills.length, 60); assert.equal(s.experiences.length, 12); assert.equal(s.experiences[0].bullets.length, 12);
  assert.equal(s.education.length, 6); assert.equal(s.education[0].notes.length, 4); assert.equal(s.certifications.length, 20);
  assert.equal(s.courses.length, 20); assert.equal(s.languages.length, 8); assert.equal(s.projects.length, 8);
  assert.equal(capped.master.clauses[0].text.length, 120); assert.equal(capped.master.clauses[0].verbatim, false);
  assert(capped.master.clauses.filter(c => c.kind === 'exp_bullet').every(c => c.text.length === 400 && c.verbatim === false));
  assert.deepEqual((await run({ ...f.golden, isCv: false })).result, { ok: false, error: 'not_cv' });
  const empty = { ...f.golden, name: null, experiences: [], education: [] };
  assert.deepEqual((await run(empty)).result, { ok: false, error: 'invalid_output' });
  assert.deepEqual((await run({ isCv: true })).result, { ok: false, error: 'invalid_output' });
  assert.deepEqual((await run(THROW)).result, { ok: false, error: 'unavailable' });
  const training = fakeProvider(f.golden, { id: 'zen', trainsOnInputs: true });
  const unlisted = { ...fakeProvider(f.golden, { id: 'unlisted', testOnly: false }), budgeted: true as const };
  const good = fakeProvider(f.golden);
  const deps = { providers: [training, unlisted, good], readFile: async () => null };
  assert((await extractMasterCv(deps, [textPart(f.text)], { dataClass: 'customer' })).ok);
  assert.equal(training.calls.length, 0); assert.equal(unlisted.calls.length, 0); assert.equal(good.calls.length, 1);
  assert.deepEqual(await extractMasterCv({ ...deps, providers: [] }, [textPart(f.text)], { dataClass: 'customer' }), { ok: false, error: 'no_provider' });
  const denied = fakeProvider(() => { throw new SanadBudgetDenied('test'); });
  assert.deepEqual(await extractMasterCv({ ...deps, providers: [denied] }, [textPart(f.text)], { dataClass: 'customer' }), { ok: false, error: 'budget_exhausted' });
  assert.deepEqual(await extractMasterCv(deps, [textPart('')], { dataClass: 'public' }), { ok: false, error: 'unreadable' });
  assert.deepEqual(await extractMasterCv(deps, [textPart('', { kind: 'pdf', pages: 5 })], { dataClass: 'customer' }), { ok: false, error: 'precheck' });
  assert.equal(normalizeVerbatim('أَإِآـ ى ة ١۲ “Text” • a|b'), 'ااا ي ه 12 text a b');
  assert.equal(verbatimChecker('التكاليف محاسب', true, 'التكاليف محاسب')('محاسب التكاليف'), true);
  assert.equal(verbatimChecker('التكاليف محاسب', true)('محاسب التكاليف'), false);
  assert.equal(verbatimChecker('one two three', true)('three two one'), false);
  assert.equal(verbatimChecker('accountant', true)('count'), false);
  assert.equal(verbatimChecker('one two three four', true)('two four'), false);
  for (const collection of ['sanad_conversations', 'sanad_cv_masters', 'sanad_tailored']) {
    assert.equal(getCollectionMeta(collection), undefined); assert.throws(() => assertReadable(collection)); assert.throws(() => assertWritable(collection));
  }
  console.log('✓ 5 synthetic fixtures; master extraction, provenance, caps, provider isolation and MCP closure');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
