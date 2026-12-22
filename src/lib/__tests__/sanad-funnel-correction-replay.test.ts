import './sanad-test-guard';
import { toMatchProfile } from '../sanad/funnel/profile';
import assert from 'node:assert/strict';
import { deliverTestQuestions } from './sanad-question-transport';
import type { Firestore } from 'firebase-admin/firestore';
import { initialFunnelState, step as engineStep } from '../sanad/funnel/engine';
import { masterServices } from '../sanad/funnel/master-services';
import { purgeConversation, RETENTION_DAYS } from '../sanad/funnel/purge';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { fakeProvider, NO_ANSWER } from '../sanad/llm/fake';
import { syntheticFidelityVerdicts } from './sanad-translation-fidelity-helpers';
import { masterCorrectionLanguageAsk } from '../sanad/funnel/copy';
import { SanadBudgetDenied, type SanadStructuredRequest } from '../sanad/llm/types';
import { FUNNEL_LIMITS, type FunnelServices, type FunnelState, type ExtractedProfile } from '../sanad/funnel/types';
import type { PdfGateResult } from '../sanad/cv/pdf-gate';
import type { MasterCv } from '../sanad/cv/types';
import type { MasterDoc } from '../sanad/cv/store';
import { correctionRaw, correctionSource } from './sanad-cv-correction-fixtures';
import { textPart } from './sanad-cv-helpers';
import { tinyPdf } from './sanad-funnel-fixtures';

type Data = Record<string, unknown>;
/** Single-threaded document/query fake. No Firebase app or service connection is created. */
function memoryDb() {
  const docs = new Map<string, Data>();
  class Ref {
    constructor(readonly path: string) {}
    get id() { return this.path.split('/').at(-1)!; }
    async get(): Promise<Snap> { return snapshot(this); }
    async set(data: Data) { docs.set(this.path, structuredClone(data)); }
    async update(data: Data) { assert(docs.has(this.path)); docs.set(this.path, { ...docs.get(this.path), ...structuredClone(data) }); }
    async delete() { docs.delete(this.path); }
    collection(name: string) { return new Query(`${this.path}/${name}`); }
  }
  interface Snap { id: string; ref: Ref; exists: boolean; data(): Data | undefined }
  const snapshot = (ref: Ref): Snap => ({ id: ref.id, ref, exists: docs.has(ref.path), data: () => structuredClone(docs.get(ref.path)) });
  class Query {
    constructor(readonly path: string, readonly predicates: ((data: Data) => boolean)[] = [], readonly max = 10000, readonly cursor = '') {}
    doc(id: string) { return new Ref(`${this.path}/${id}`); }
    where(key: string, op: string, value: unknown) {
      return new Query(this.path, [...this.predicates, data => {
        if (op === '==') return data[key] === value;
        if (op === '<=') return typeof data[key] === 'number' && typeof value === 'number' && data[key] <= value;
        throw new Error('Unsupported fake query');
      }], this.max, this.cursor);
    }
    limit(max: number) { return new Query(this.path, this.predicates, max, this.cursor); }
    startAfter(snap: Snap) { return new Query(this.path, this.predicates, this.max, snap.id); }
    async get() {
      const found = [...docs].filter(([path, data]) => path.startsWith(`${this.path}/`)
        && !path.slice(this.path.length + 1).includes('/') && path.split('/').at(-1)! > this.cursor
        && this.predicates.every(p => p(data))).sort(([a], [b]) => a.localeCompare(b)).slice(0, this.max)
        .map(([path]) => snapshot(new Ref(path)));
      return { docs: found, empty: found.length === 0, size: found.length };
    }
  }
  const writes = () => ({
    get: (ref: Ref) => ref.get(), set: (ref: Ref, data: Data) => { void ref.set(data); },
    create: (ref: Ref, data: Data) => { assert(!docs.has(ref.path)); void ref.set(data); },
    update: (ref: Ref, data: Data) => { void ref.update(data); }, delete: (ref: Ref) => { void ref.delete(); },
    commit: async () => undefined,
  });
  const db = { collection: (name: string) => new Query(name), doc: (path: string) => new Ref(path), batch: writes,
    runTransaction: async <T>(fn: (tx: ReturnType<typeof writes>) => Promise<T>) => fn(writes()),
  } as unknown as Firestore;
  return { db, docs };
}

const correction = 'خبرتي 5 سنين مش 4، وساكن في الشيخ زايد مش 6 أكتوبر';
const courseRequest = 'عايز اضيف كورس سلامه مهنيه OSHA خدته سنة 2023';
const courseName = 'سلامه مهنيه OSHA', translatedName = 'Occupational Safety and Health (OSHA) Course';
const profile: ExtractedProfile = { track: 'engineering', roleIds: ['eng_civil'], years: 4, cityText: '6th of October',
  governorate: 'giza', metro: 'greater_cairo', gender: null, militaryStatus: null, nationality: null,
  certificates: [], skills: [], currentEmployer: null, summaryAr: 'مهندس مدني', facts: [] };
function card(): FunnelState {
  return { ...initialFunnelState({ nowMs: 0 }), stage: 'editing', profile: structuredClone(profile),
    consent: { version: 'consent-v2', atMs: 0, inboundId: 'consent', reply: '1' }, cvSource: [textPart(correctionSource)],
    paid: { activationId: 'paid', atMs: 0, by: 'staff' },
    applyConsent: { version: 'apply-v1', atMs: 0, inboundId: 'apply', reply: '1', decision: 'granted' } };
}
let clock = 100;
const inbound = (text: string) => ({ kind: 'inbound' as const, adLead: false,
  message: { id: `in${++clock}`, atMs: clock, kind: 'text' as const, text, file: null } });
const unexpected = async (): Promise<never> => { throw new Error('Unexpected service call'); };
function setup(state: FunnelState, mode = 'success') {
  const memory = memoryDb(), convId = 'sim_correction', subjectId = 'correction-subject', store = memoryBlobStore();
  const rendered: MasterCv[] = [];
  let gateCalls = 0;
  const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => {
    if (req.label === 'sanad.master-extract') return correctionRaw;
    const verdict = syntheticFidelityVerdicts(req);
    if (verdict) return verdict;
    if (req.label === 'sanad.cv-translate') {
      if (mode !== 'course') return NO_ANSWER;
      const { clauses } = JSON.parse(req.user);
      return { clauses: [{ clauseId: clauses[0].clauseId, text: translatedName }] };
    }
    if (mode.startsWith('course')) return { ops: [
      { op: 'add', section: 'courses', kind: 'course_name', text: courseName },
      { op: 'add', section: 'courses.new.date', kind: 'course_date', text: '2023' },
    ] };
    if (mode === 'budget') throw new SanadBudgetDenied('exhausted');
    if (mode === 'malformed') return { ops: [] };
    if (mode === 'invalid_output') return { ops: [{ op: 'replace', clauseId: 'c9999', text: '5 سنين' }] };
    const master = JSON.parse(req.user.split('\n<<<CORRECTION>>>')[0]).master as MasterCv;
    if (mode === 'ambiguous_target') return { ops: [{ op: 'replace', clauseId: master.sections.headline, text: '5 سنين' }] };
    if (mode === 'unsafe' || mode === 'partial') return { ops: [
      { op: 'replace', clauseId: master.sections.experiences[0].title, text: 'مهندس موقع' },
      ...(mode === 'partial' ? [{ op: 'replace', clauseId: master.sections.experiences[0].dates, text: '5 سنين' }] : []),
    ] };
    return { ops: [{ op: 'replace', clauseId: master.sections.experiences[0].dates, text: '5 سنين' },
      { op: 'replace', clauseId: master.sections.contact.location, text: 'الشيخ زايد' }] };
  });
  const persist = (s: FunnelState) => memory.docs.set(`sanad_conversations/${convId}`, { state: structuredClone(s), subjectId,
    revokedSubjects: [], purge: null, lease: null, transport: 'sim', numberHash: 'fake' });
  persist(state);
  const masters = masterServices({ db: memory.db, convId, subjectId, numberHash: 'fake', nowMs: clock, env: {}, blobStore: store,
    moderatorActive: async () => true,
    renderMaster: async master => { rendered.push(structuredClone(master)); return { pdf: tinyPdf(), pages: 1 }; },
    gate: async () => ({ ok: mode !== 'gate_once' || ++gateCalls > 1, pages: 1 } as PdfGateResult),
  }, () => ({ providers: [provider], readFile: async () => null }));
  const services: FunnelServices = { ...masters, async applyCorrection(_p, text) {
    assert(text.length <= FUNNEL_LIMITS.maxCorrectionChars);
    return { ok: true, profile: { ...profile, years: 5, cityText: 'الشيخ زايد' } };
  }, moderatorActive: async () => true, recordForward: unexpected, previewAvailability: unexpected,
  claimExtraction: unexpected, releaseExtraction: unexpected, transcribe: unexpected, extractCv: unexpected,
  buildPreview: unexpected, markPreviewUsed: unexpected, priceTextAr: async () => null, profileId: () => 'fake' };
  return { ...memory, convId, subjectId, store, provider, services, rendered, persist, masters };
}

// This fixture delivers each reply before the next customer turn.
const step: typeof engineStep = async (state, input, services) => {
  const result = await engineStep(state, input, services);
  deliverTestQuestions(result, input);
  return result;
};

async function main() {
  const initial = card(), f = setup(initial);
  const edited = await step(initial, inbound(correction), f.services);
  assert.deepEqual(edited.state.profileCorrections, [correction]); assert.equal(edited.state.profile?.years, 5);
  assert.equal(initial.profileCorrections, undefined); f.persist(edited.state);
  // Phase M: the first master goes through the completion interview; ending it early renders the draft as is.
  const interview = await step(edited.state, inbound('1'), f.services);
  assert(!interview.replies.some(r => r.kind === 'document'));
  assert.equal(interview.state.master?.interview?.current?.kind, 'contact'); f.persist(interview.state);
  const built = await step(interview.state, inbound('كفاية كده'), f.services);
  assert.equal(built.state.stage, 'cv_review'); assert(built.replies.some(r => r.kind === 'document'));
  assert.equal(built.state.master?.interview, undefined); assert.equal(built.state.master?.interviewDone, true);
  const saved = f.docs.get(`sanad_cv_masters/${f.convId}`) as unknown as MasterDoc;
  assert.equal(saved.current.version, 1); assert.deepEqual(saved.history.map(h => h.origin), ['extracted']);
  assert(saved.current.clauses.some(c => c.text === '5 years'));
  assert(saved.current.clauses.some(c => c.text === 'Sheikh Zayed'));
  assert(saved.current.clauses.some(c => c.kind === 'summary' && c.text.startsWith('5 years of')));
  assert.deepEqual(f.rendered[0], saved.current);
  assert.equal(f.provider.calls.filter(c => c.label === 'sanad.master-correct').length, 1);
  assert(f.provider.calls.filter(c => c.label === 'sanad.master-correct').every(c => c.dataClass === 'customer'));
  f.persist(built.state);
  await f.masters.buildMaster({ pool: 'paid', dataClass: 'customer' });
  await f.masters.buildMaster({ pool: 'paid', dataClass: 'customer', source: [textPart(correctionSource)] });
  assert.equal(f.provider.calls.filter(c => c.label === 'sanad.master-correct').length, 1);
  console.log('✓ card correction reaches the first saved and rendered master; resend and replacement rebuild never replay');

  // A new successful profile extraction owns a new source and cannot replay the previous card's edits.
  const replacementState = card(); replacementState.stage = 'awaiting_cv'; replacementState.profileCorrections = [correction];
  const replacement = setup(replacementState);
  replacement.services.extractCv = async () => ({ ok: true, profile });
  const replaced = await step(replacementState, inbound(correctionSource), replacement.services);
  assert.deepEqual(replaced.state.profileCorrections, []); assert.equal(replaced.state.profile?.years, 4);
  replacement.persist(replaced.state);
  const replacementDraft = await replacement.masters.buildMasterDraft!({ dataClass: 'customer' }); assert(replacementDraft.ok);
  assert.equal(replacement.provider.calls.filter(c => c.label === 'sanad.master-correct').length, 0);
  assert(replacementDraft.master.clauses.some(c => c.text === 'Four years'));
  // Start another upload while the four-year draft is still stored.
  const nextCard = await step(replacementState, inbound(correctionSource), replacement.services);
  replacement.persist(nextCard.state);
  const correctedReplacement = await step(nextCard.state, inbound(correction), replacement.services);
  replacement.persist(correctedReplacement.state);
  const confirmed = await step(correctedReplacement.state, inbound('1'), replacement.services);
  assert.equal(toMatchProfile(confirmed.state, 'synthetic')?.years, 5);
  replacement.persist(confirmed.state);
  const rebuilt = await replacement.masters.buildMasterDraft!({ dataClass: 'customer' });
  assert(rebuilt.ok && rebuilt.master.clauses.some(c => c.text === '5 years'));
  assert.equal(rebuilt.master.version, replacementDraft.master.version + 1);
  const renderedReplacement = await step(confirmed.state, inbound('كفاية كده'), replacement.services);
  assert(renderedReplacement.replies.some(r => r.kind === 'document'));
  assert.deepEqual(replacement.rendered.at(-1), rebuilt.master);
  assert.equal(replacement.provider.calls.filter(c => c.label === 'sanad.master-correct').length, 1);
  const failedReplacement = setup(replacementState);
  failedReplacement.services.extractCv = async () => ({ ok: false, error: 'unreadable' });
  const failedExtract = await step(replacementState, inbound(correctionSource), failedReplacement.services);
  assert.deepEqual(failedExtract.state.profileCorrections, [correction], 'a failed extraction keeps the original corrections');

  const pdfRetryState = card(); pdfRetryState.profileCorrections = [correction];
  const pdfRetry = setup(pdfRetryState, 'gate_once');
  const gated = await pdfRetry.masters.buildMaster({ pool: 'paid', dataClass: 'customer' });
  assert(!gated.ok && gated.error === 'master_pdf_gate');
  pdfRetryState.master = { status: 'failed', version: null, hash: null, editRounds: 0, failures: 1 }; pdfRetry.persist(pdfRetryState);
  const retried = await pdfRetry.masters.buildMaster({ pool: 'paid', dataClass: 'customer' }); assert(retried.ok);
  assert.equal(retried.version, 1); assert(pdfRetry.rendered[1].clauses.some(c => c.text === '5 years'));
  assert.equal(pdfRetry.provider.calls.filter(c => c.label === 'sanad.master-extract').length, 1);
  assert.equal(pdfRetry.provider.calls.filter(c => c.label === 'sanad.master-correct').length, 1);
  console.log('✓ failed first PDF retries the saved corrected version without extracting or replaying again');

  for (const mode of ['ambiguous_target', 'malformed', 'invalid_output', 'budget']) {
    const s = card(); s.profileCorrections = [correction]; const failure = setup(s, mode);
    const reply = await failure.masters.buildMaster({ pool: 'paid', dataClass: 'customer' });
    assert(reply.ok, mode); assert.equal(reply.languageAsk, undefined);
    assert(failure.rendered[0].clauses.some(c => c.text === 'Four years'), mode);
  }
  const ordered = card(); ordered.profileCorrections = [correction, correction.replace('5', '٥')];
  const order = setup(ordered); await order.masters.buildMaster({ pool: 'paid', dataClass: 'customer' });
  const replayCalls = order.provider.calls.filter(c => c.label === 'sanad.master-correct');
  assert.equal(replayCalls.length, 2); assert(replayCalls[0].user.includes(`\n${correction}\n`));
  assert(replayCalls[1].user.includes(`\n${ordered.profileCorrections[1]}\n`));
  const alreadyEdited = card(); alreadyEdited.profileCorrections = [correction];
  alreadyEdited.master = { status: 'failed', version: null, hash: null, editRounds: 1, failures: 0 };
  const skip = setup(alreadyEdited); await skip.masters.buildMaster({ pool: 'paid', dataClass: 'customer' });
  assert.equal(skip.provider.calls.filter(c => c.label === 'sanad.master-correct').length, 0);
  console.log('✓ replay runs in order, skips failures silently and respects prior master edits');

  for (const mode of ['unsafe', 'partial']) {
    const direct = setup(card(), mode);
    const first = await direct.masters.buildMaster({ pool: 'paid', dataClass: 'customer' }); assert(first.ok);
    const corrected = await direct.masters.correctMaster({ text: 'المسمى الوظيفي: مهندس موقع، خبرتي 5 سنين', inboundId: 'edit-language' });
    const current = direct.docs.get(`sanad_cv_masters/${direct.convId}`) as unknown as MasterDoc;
    assert(corrected.languageAsk?.includes('Site Engineer'));
    if (mode === 'unsafe') {
      assert(!corrected.ok); assert.equal(corrected.error, 'language_mismatch'); assert.equal(current.current.version, first.version);
    } else {
      assert(corrected.ok); assert.equal(corrected.version, first.version + 1); assert(corrected.changes?.includes('Four years → 5 years'));
    }
    assert.equal(current.current.clauses.find(c => c.id === current.current.sections.experiences[0].title)!.text, 'Civil Engineer');
  }
  const ask = setup(card());
  ask.services.correctMaster = async () => ({ ok: false, error: 'language_mismatch', languageAsk: 'بالإنجليزي (مثلاً: Site Engineer)' });
  const reviewing = { ...card(), stage: 'cv_review' as const, master: { status: 'editing' as const, version: 1, hash: 'old', editRounds: 0, failures: 0 } };
  const asked = await step(reviewing, inbound('المسمى الوظيفي مهندس موقع'), ask.services);
  assert.equal(asked.state.master?.status, 'editing'); assert(asked.replies.some(r => r.kind === 'text' && r.text.includes('Site Engineer')));
  ask.services.correctMaster = async () => ({ ok: true, version: 2, hash: 'new', languageAsk: 'بالإنجليزي (مثلاً: Site Engineer)', changes: 'Four years → 5 years',
    document: { fileId: 'fake_pdf', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } });
  const partial = await step(reviewing, inbound(correction), ask.services);
  assert(partial.replies.some(r => r.kind === 'document' && r.caption?.includes('Four years → 5 years')));
  assert(partial.replies.some(r => r.kind === 'text' && r.text.includes('Site Engineer')));
  console.log('✓ language asks reach the customer for blocked and partially applied corrections');

  for (const mode of ['course', 'course_outage']) {
    const fixture = setup(card(), mode);
    const first = await fixture.masters.buildMaster({ pool: 'paid', dataClass: 'customer' });
    assert(first.ok);
    const state = { ...reviewing, master: { ...reviewing.master, hash: first.hash, version: first.version } };
    fixture.persist(state);
    assert.equal(fixture.rendered[0].lang, 'en');
    assert.equal(fixture.rendered[0].sections.courses.length, 0);
    const turn = await step(state, inbound(courseRequest), fixture.services);
    const doc = fixture.docs.get(`sanad_cv_masters/${fixture.convId}`) as unknown as MasterDoc;
    assert.equal(turn.handoff, null);
    assert.equal(turn.state.master?.failures, 0);
    const request = fixture.provider.calls.find(c => c.label === 'sanad.cv-translate')!;
    assert.equal(request.dataClass, 'customer');
    const { lang, clauses } = JSON.parse(request.user);
    assert.equal(lang, 'en');
    assert.deepEqual(clauses, [{ clauseId: clauses[0].clauseId, kind: 'course_name', text: courseName }]);
    if (mode === 'course') {
      assert.equal(turn.state.master?.unclearEdits, 0);
      assert.equal(turn.state.master?.status, 'awaiting');
      assert.equal(doc.current.version, first.version + 1);
      assert.deepEqual(fixture.rendered.at(-1), doc.current);
      const [course] = doc.current.sections.courses;
      const name = doc.current.clauses.find(c => c.id === course.name)!;
      assert.equal(name.text, translatedName); assert.equal(name.origin, 'customer_edit'); assert.equal(name.verbatim, true);
      assert.equal(doc.current.clauses.find(c => c.id === course.date)?.text, '2023');
      assert(turn.replies.some(r => r.kind === 'document' && r.caption.includes(`+ ${translatedName} — 2023 (اتترجمت من كلامك)`)));
      assert.deepEqual(turn.events.find(e => e.name === 'master_edited')?.meta,
        { version: doc.current.version, hash: doc.current.hash, translated: 1 });
    } else {
      assert.equal(turn.state.master?.unclearEdits, 1);
      assert.equal(turn.state.master?.status, 'editing');
      assert.equal(doc.current.hash, first.hash); assert.equal(fixture.rendered.length, 1);
      assert.deepEqual(turn.replies, [{ kind: 'text', text: masterCorrectionLanguageAsk('en', courseName) }]);
      assert.deepEqual(turn.events.find(e => e.name === 'master_edit_failed')?.meta,
        { error: 'language_mismatch', counter: 'unclear', n: 1 });
      assert(!JSON.stringify(turn.events).includes(courseName));
    }
  }
  console.log('✓ Arabic OSHA edit saves and renders the checked English course with its date, or asks without spending a failure');

  const missing = setup(card(), 'malformed');
  const seeded = await missing.masters.buildMaster({ pool: 'paid', dataClass: 'customer' }); assert(seeded.ok);
  const notFound = await missing.masters.correctMaster({ text: 'Change my job at Unknown Corp to Team Lead', inboundId: 'missing-item' });
  assert.deepEqual(notFound, { ok: false, error: 'missing_item' });
  const unmodified = missing.docs.get(`sanad_cv_masters/${missing.convId}`) as unknown as MasterDoc;
  assert.equal(unmodified.current.hash, seeded.hash); assert.equal(missing.rendered.length, 1);
  console.log('✓ an empty correction result reaches the engine as missing_item without saving or rendering a version');

  const capped = card(); capped.profileCorrections = ['one', 'two', 'three'];
  const bounds = setup(capped), long = 'x'.repeat(FUNNEL_LIMITS.maxCorrectionChars + 50);
  const bounded = await step(capped, inbound(long), bounds.services);
  assert.equal(bounded.state.profileCorrections?.length, 4, 'a correction after the last edit round is kept too');
  assert.equal(bounded.state.profileCorrections?.at(-1)?.length, FUNNEL_LIMITS.maxCorrectionChars);
  const erased = await step(edited.state, inbound('امسح بياناتي'), f.services);
  assert(erased.erase); assert.deepEqual(erased.state.profileCorrections, []); assert.equal(erased.state.profile, null);
  const retired = card(); retired.lastGenuineInboundMs = 0; retired.profileCorrections = [correction];
  const retention = setup(retired);
  await purgeConversation({ db: retention.db, blobStore: retention.store }, retention.convId, 'retention', (RETENTION_DAYS + 1) * 86_400_000);
  const purged = retention.docs.get(`sanad_conversations/${retention.convId}`)!.state as FunnelState;
  assert.equal(purged.profile, null); assert.equal(purged.profileCorrections?.length ?? 0, 0);
  console.log('✓ stored card texts are capped; immediate erasure and retention purge clear them with the profile');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
