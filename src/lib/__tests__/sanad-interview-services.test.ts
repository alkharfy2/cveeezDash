import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { masterServices } from '../sanad/funnel/master-services';
import { initialFunnelState } from '../sanad/funnel/engine';
import type { FunnelServicesContext } from '../sanad/funnel/services';
import { fakeProvider } from '../sanad/llm/fake';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { readMaster, attachMasterPdf } from '../sanad/cv/store';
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
  console.log('✓ Interview services persist draft edits and approval origin without rendering; final PDF gate remains mandatory');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
