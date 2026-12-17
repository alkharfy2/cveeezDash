import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { masterServices } from '../sanad/funnel/master-services';
import { initialFunnelState } from '../sanad/funnel/engine';
import { buildFunnelServices, type FunnelServicesContext } from '../sanad/funnel/services';
import { cairoAt } from '../sanad/alloc/config';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { digestIdFor } from '../sanad/daily/store';
import type { SanadStructuredRequest } from '../sanad/llm/types';
import { fakeProvider } from '../sanad/llm/fake';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { readMaster, attachMasterPdf, saveMasterVersion } from '../sanad/cv/store';
import { interviewInstruction } from '../sanad/cv/gaps';
import { validateMaster } from '../sanad/cv/master';
import { textPart } from './sanad-cv-helpers';

async function main() {
  const state = initialFunnelState({ nowMs: 1 }); state.cvSource = [textPart(MASTER_CV_FIXTURES[0].text)];
  const docs = new Map<string, Record<string, unknown>>([['sanad_conversations/synthetic', { state }]]);
  const snap = (path: string) => ({ data: () => structuredClone(docs.get(path)), exists: docs.has(path) });
  const ref = (path: string) => ({ path, get: async () => snap(path) });
  const db = { collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    runTransaction: async <T>(run: (tx: unknown) => Promise<T>) => run({ get: async (r: { path: string }) => snap(r.path),
      set: (r: { path: string }, value: Record<string, unknown>) => docs.set(r.path, structuredClone(value)),
      update: (r: { path: string }, value: Record<string, unknown>) => Object.assign(docs.get(r.path)!, value) }) } as unknown as Firestore;
  let renders = 0, gates = 0;
  const context: FunnelServicesContext = { db, convId: 'synthetic', subjectId: 'synthetic_subject', nowMs: 10,
    numberHash: 'synthetic_number', env: {}, blobStore: memoryBlobStore(), moderatorActive: async () => true,
    renderMaster: async () => { renders++; return { pdf: new Uint8Array([1]), pages: 1 }; },
    gate: async () => {
      gates++; const pdfjs = { ok: false, pages: 1, problems: ['missing_text' as const], missing: [], extra: [], minFontPt: 10, warnings: [] };
      return { ...pdfjs, disagreement: false, engines: { pdfjs,
        poppler: { engine: 'poppler', version: null, ok: false, pages: 1, problems: ['missing_text'], missing: [], extra: [] } } } as Awaited<ReturnType<NonNullable<FunnelServicesContext['gate']>>>;
    } };
  const extraction = fakeProvider(MASTER_CV_FIXTURES[0].golden);
  const services = masterServices(context, () => ({ providers: [extraction], readFile: async () => null }));
  const built = await services.buildMasterDraft!({ dataClass: 'customer' });
  assert(built.ok); assert.equal(built.eligible, true); assert.equal(renders, 0); assert.equal(gates, 0);
  let stored = await readMaster(db, 'synthetic'); assert(stored); assert.equal(stored.pdf, null);
  assert.equal(stored.interviewDraft, true); assert.equal(stored.approval, null);
  const second = await services.buildMasterDraft!({ dataClass: 'customer' });
  assert(second.ok); assert.equal(second.eligible, true); assert.equal(extraction.calls.length, 1);
  const gap = { kind: 'tasks' as const, itemId: built.master.sections.experiences[0].id, suggestion: true };
  const approvedLines = ['Prepare reports', 'Review records', 'Maintain documents'];
  const answer = approvedLines.join('\n');
  const corrected = await services.correctMasterDraft!({ gap, answer, approvedLines,
    text: `${interviewInstruction(gap)}: ${answer}`, inboundId: 'answer1' });
  assert(corrected.ok); assert.equal(renders, 0); assert.equal(gates, 0);
  stored = await readMaster(db, 'synthetic'); assert(stored);
  assert.equal(stored.history.at(-1)?.origin, 'customer_approved'); assert.equal(stored.sourceInboundId, 'answer1');
  assert.equal(stored.pdf, null); assert.deepEqual(validateMaster(stored.current), []);
  const replayed = await services.correctMasterDraft!({ gap, answer, approvedLines,
    text: `${interviewInstruction(gap)}: ${answer}`, inboundId: 'answer1' });
  assert(replayed.ok); assert.equal(replayed.master.version, corrected.master.version);
  const rendered = await services.renderCurrent!();
  assert(!rendered.ok); assert.equal(rendered.error, 'master_pdf_gate');
  assert.equal(renders, 1); assert.equal(gates, 1); assert.equal((await readMaster(db, 'synthetic'))!.pdf, null);
  assert.equal(context.blobStore && (context.blobStore as ReturnType<typeof memoryBlobStore>).calls.put.length, 0);
  // A draft reminder does not spend the normal PDF-review reminder allowance.
  const reminderPath = `sanad_master_reminder_versions/synthetic_${stored.current.hash}`;
  docs.set(reminderPath, { count: 1 });
  docs.set('sanad_files/synthetic_pdf', { kind: 'pdf', status: 'active', subjectKey: 'synthetic_subject', sha256: 'a'.repeat(64) });
  const attached = await attachMasterPdf(db, 'synthetic', { fileId: 'synthetic_pdf', sha256: 'a'.repeat(64), pages: 1,
    lang: 'en', masterHash: stored.current.hash, nowMs: 20 });
  assert(attached.ok); assert.equal(attached.doc.interviewDraft, undefined);
  assert.equal(docs.get(reminderPath)!.count, 0);
  const finalized = await services.buildMasterDraft!({ dataClass: 'customer' });
  assert(finalized.ok); assert.equal(finalized.eligible, false, 'rendered masters never re-enter the interview');
  docs.set('sanad_cv_masters/synthetic', { ...stored, interviewDraft: true });
  docs.set('sanad_conversations/synthetic', { state: { ...state, master: { version: stored.current.version } } });
  const versioned = await services.buildMasterDraft!({ dataClass: 'customer' });
  assert(versioned.ok); assert.equal(versioned.eligible, false, 'a committed conversation master is not a crashed first draft');
  docs.set('sanad_conversations/synthetic', { state });
  const { interviewDraft: _draft, ...legacy } = stored;
  docs.set('sanad_cv_masters/synthetic', legacy);
  const prePhaseM = await services.buildMasterDraft!({ dataClass: 'customer' });
  assert(prePhaseM.ok); assert.equal(prePhaseM.eligible, false, 'legacy unrendered masters retain their old flow');
  docs.set('sanad_cv_masters/synthetic', { ...stored, subjectId: 'another_subject' });
  assert.equal((await services.buildMasterDraft!({ dataClass: 'customer' })).ok, false);
  // The gateway schedule reads today's allocations once through the existing convId+digestYmd index.
  const today = '2026-12-06', afterDigest = cairoAt(today, '10:00'), deadline = cairoAt(today, '13:00');
  const scheduleDocs = new Map<string, Record<string, unknown>>([
    ['sanad_config/daily', { ...DEFAULT_DAILY_CONFIG, enabled: true }],
  ]);
  const allocations = [
    { id: 'a', convId: context.convId, digestYmd: today, state: 'released', digestDeliveredAtMs: null, ackDeadlineMs: deadline },
    { id: 'b', convId: context.convId, digestYmd: today, state: 'reserved', digestDeliveredAtMs: null as number | null, ackDeadlineMs: deadline },
  ];
  let allocationReads = 0;
  const query = (filters: [string, unknown][] = []) => ({
    where(field: string, op: string, value: unknown) {
      assert.equal(op, '=='); assert(['convId', 'digestYmd'].includes(field)); return query([...filters, [field, value]]);
    },
    limit(n: number) { assert.equal(n, 20); return query(filters); },
    async get() {
      allocationReads++;
      const rows = allocations.filter(a => filters.every(([field, value]) => a[field as 'convId' | 'digestYmd'] === value)).slice(0, 20);
      return { empty: !rows.length, docs: rows.map(a => ({ id: a.id, data: () => structuredClone(a) })) };
    },
  });
  const scheduleDb = { doc: (path: string) => ({ get: async () => ({ data: () => scheduleDocs.get(path) }) }),
    collection: (name: string) => { assert.equal(name, 'sanad_allocations'); return query(); } } as unknown as Firestore;
  const gatewayServices = buildFunnelServices({ ...context, db: scheduleDb });
  const preparing = gatewayServices.listPreparing!;
  assert.equal(await preparing(cairoAt(today, '08:00')), false);
  assert.equal(await preparing(afterDigest), true, 'a released first row does not hide a reserved allocation');
  assert.equal(allocationReads, 1, 'one bounded query checks every candidate');
  assert.equal(await preparing(deadline), false, 'the acknowledgement deadline has passed');
  assert.equal(await preparing(cairoAt('2026-12-07', '10:00')), false, 'yesterday\'s reservations do not count');
  assert.equal(await preparing(cairoAt('2026-12-04', '10:00')), false, 'weekends do not promise a list');
  allocations[1].digestDeliveredAtMs = afterDigest;
  assert.equal(await preparing(afterDigest), false);
  allocations[1].digestDeliveredAtMs = null;
  const digestPath = `sanad_digests/${digestIdFor(context.convId, today)}`;
  scheduleDocs.set(digestPath, { subjectId: context.subjectId, deliveredAtMs: afterDigest });
  assert.equal(await preparing(afterDigest), false, 'delivered digests use the next scheduled list');
  scheduleDocs.set(digestPath, { subjectId: context.subjectId, status: 'built' });
  assert.equal(await preparing(afterDigest), true, 'an undelivered built digest is still preparing');
  await polishCases();
  console.log('✓ Interview services persist draft edits and approval origin without rendering; final PDF gate remains mandatory');
}
/** #108: a polished draft replaces the draft only after it passes the PDF gate; then the bullets alone; then nothing. */
async function polishCases() {
  const state = initialFunnelState({ nowMs: 1 }); state.cvSource = [textPart(MASTER_CV_FIXTURES[0].text)];
  const docs = new Map<string, Record<string, unknown>>([['sanad_conversations/synthetic', { state }]]);
  const snap = (path: string) => ({ data: () => structuredClone(docs.get(path)), exists: docs.has(path) });
  const ref = (path: string) => ({ path, get: async () => snap(path) });
  const db = { collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }),
    runTransaction: async <T>(run: (tx: unknown) => Promise<T>) => run({ get: async (r: { path: string }) => snap(r.path),
      create: (r: { path: string }, value: Record<string, unknown>) => docs.set(r.path, structuredClone(value)),
      set: (r: { path: string }, value: Record<string, unknown>) => docs.set(r.path, structuredClone(value)),
      update: (r: { path: string }, value: Record<string, unknown>) => Object.assign(docs.get(r.path)!, value) }) } as unknown as Firestore;
  let renders = 0;
  const gateResults: boolean[] = [], headlineText = 'Senior Site Engineer | Civil Engineer';
  const unreadable = 'Prepared weekly progress reports';
  const result = (ok: boolean) => {
    // A failing gate reports the polished headline as unreadable (the Arabic mixed-name case of Dec 17).
    const pdfjs = { ok, pages: 1, problems: ok ? [] : ['missing_text' as const], missing: ok ? [] : [headlineText, unreadable], extra: [], minFontPt: 10, warnings: [] };
    return { ...pdfjs, disagreement: false, engines: { pdfjs, poppler: { engine: 'poppler', version: null, ok, pages: 1,
      problems: ok ? [] : ['missing_text'], missing: [], extra: [] } } } as Awaited<ReturnType<NonNullable<FunnelServicesContext['gate']>>>;
  };
  const context: FunnelServicesContext = { db, convId: 'synthetic', subjectId: 'synthetic_subject', nowMs: 10,
    numberHash: 'synthetic_number', env: {}, blobStore: memoryBlobStore(), moderatorActive: async () => true,
    renderMaster: async () => { renders++; return { pdf: new Uint8Array([1]), pages: 1 }; },
    gate: async () => result(gateResults.shift() ?? false) };
  const built = await masterServices(context, () => ({ providers: [fakeProvider(MASTER_CV_FIXTURES[0].golden)], readFile: async () => null }))
    .buildMasterDraft!({ dataClass: 'customer' });
  assert(built.ok);
  const m = built.master, x1 = m.sections.experiences[0], text = (id: string) => m.clauses.find(c => c.id === id)!.text;
  const draft = { headline: { text: headlineText, cites: [x1.title, m.sections.headline!] }, summary: [],
    experiences: [{ id: x1.id, bullets: [{ text: `${text(x1.bullets[0]).replace(/\.$/u, '')} and ${text(x1.bullets[1]).replace(/\.$/u, '').replace(/^Reviewed/u, 'reviewed')}`,
      cites: [x1.bullets[0], x1.bullets[1]] }, { text: unreadable, cites: [x1.bullets[2]] }] }] };
  const provider = fakeProvider((req: SanadStructuredRequest<unknown>) => req.label === 'sanad.master-polish' ? draft : MASTER_CV_FIXTURES[0].golden);
  const polisher = masterServices(context, () => ({ readFile: async () => null, providers: [provider] }));
  // Every render fails the gate: the draft stays as it is and no customer is handed off. The second try drops the
  // unreadable headline; the bullets-only try is the same CV, so it is not rendered again.
  gateResults.push(false, false, false);
  const failed = await polisher.polishMaster!(null);
  assert(failed.ok && !failed.polished); assert.equal(failed.counts?.gateFailed, 1); assert.equal(renders, 2);
  let stored = await readMaster(db, 'synthetic'); assert(stored);
  assert.equal(stored.current.hash, m.hash); assert.equal(stored.history.at(-1)?.origin, 'extracted');
  // #17: the interview turn may replay after the checked polish was already saved.
  const gap = { kind: 'linkedin' as const }, answer = 'https://linkedin.com/in/synthetic-person';
  const input = { gap, answer, text: `${interviewInstruction(gap)}: ${answer}`, inboundId: 'answer-X' };
  const answered = await polisher.correctMasterDraft!(input); assert(answered.ok);
  // #26: the gate drops the new headline and one of two bullets. Count only what was saved.
  gateResults.length = 0; gateResults.push(false, true);
  const partial = await polisher.polishMaster!(7);
  assert.equal(JSON.parse(provider.calls.filter(c => c.label === 'sanad.master-polish').at(-1)!.user).years, 7);
  assert(partial.ok && partial.polished); assert.equal(partial.counts?.gateFallback, 1); assert.equal(partial.counts?.headline, 0);
  assert.equal(renders, 4);
  stored = await readMaster(db, 'synthetic'); assert(stored);
  assert.equal(stored.history.at(-1)?.origin, 'sanad_polished'); assert.deepEqual(validateMaster(stored.current), []);
  assert.equal(stored.current.clauses.find(c => c.id === stored!.current.sections.headline)!.text, 'Civil Engineer');
  assert.equal(stored.current.sections.experiences[0].bullets.filter(id => stored!.current.clauses.find(c => c.id === id)!.origin === 'sanad_polished').length, 1);
  assert.equal(partial.counts?.bullets, 1); assert.equal(partial.counts?.summary, 0);
  assert.equal(partial.counts?.fallbacks, stored.current.clauses.filter(c => c.kind === 'exp_bullet' && c.origin !== 'sanad_polished').length);
  assert.equal(stored.sourceInboundId, 'answer-X'); assert(stored.pdf);
  const replayed = await polisher.correctMasterDraft!(input);
  assert(replayed.ok); assert.deepEqual(replayed.master, stored.current);
  assert.deepEqual(await polisher.polishMaster!(7), { ok: true, polished: false }); assert.equal(renders, 4);
  const review = await polisher.renderCurrent!(); assert(review.ok && review.polished); assert.equal(renders, 4);
  // #27: a dispatched version and a subsequent customer edit get the ordinary review.
  docs.set('sanad_conversations/synthetic', { state: { ...state, master: { offered: { version: review.version, hash: review.hash } } } });
  const resent = await polisher.renderCurrent!(); assert(resent.ok && !resent.polished);
  const calls = () => provider.calls.filter(c => c.label === 'sanad.master-polish').length;
  const before = calls();
  gateResults.push(true);
  const edited = await polisher.correctMaster({ text: 'updated@example.com', inboundId: 'edit-email' });
  assert(edited.ok && !edited.polished); assert.equal(calls(), before);
  // #18: editing away the last polished bullet must not trigger a second polish of this CV.
  const restored = await saveMasterVersion(db, 'synthetic', context.subjectId, { ...answered.master, version: edited.version + 1 },
    { expectedVersion: edited.version, origin: 'customer_edit', nowMs: 11, inboundId: 'restore-bullets' });
  assert(restored.ok && !restored.doc.current.clauses.some(c => c.origin === 'sanad_polished'));
  assert.deepEqual(await polisher.polishMaster!(7), { ok: true, polished: false }); assert.equal(calls(), before);
  // A new direct extraction starts its own history, even when the prior CV was polished and edited.
  gateResults.push(true);
  const replacement = await polisher.buildMaster({ pool: 'paid', dataClass: 'customer', years: 8,
    source: [textPart(MASTER_CV_FIXTURES[0].text, { inboundId: 'replacement' })] });
  assert(replacement.ok && replacement.polished); assert.equal(calls(), before + 1);
  assert.equal(replacement.polishCounts?.bullets, 2); assert.equal(replacement.polishCounts?.headline, 1);
  stored = await readMaster(db, 'synthetic'); assert(stored);
  assert.deepEqual(stored.history.slice(-2).map(h => h.origin), ['extracted', 'sanad_polished']);
  assert.equal(stored.sourceInboundId, null);
  assert.deepEqual(await polisher.polishMaster!(8), { ok: true, polished: false });
  assert.equal(calls(), before + 1); assert.equal(renders, 6, 'the direct build reuses the checked PDF');
  // The same non-draft path works on the first build, with only a headline accepted.
  docs.delete('sanad_cv_masters/synthetic'); docs.set('sanad_conversations/synthetic', { state });
  draft.experiences = []; gateResults.push(true);
  const first = await polisher.buildMaster({ pool: 'paid', dataClass: 'customer', years: null });
  assert(first.ok && first.polished); assert.equal(first.polishCounts?.headline, 1); assert.equal(first.polishCounts?.bullets, 0);
  assert.equal(calls(), before + 2); assert.equal(renders, 7);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
