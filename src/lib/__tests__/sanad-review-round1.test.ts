import './sanad-test-guard';
import { sanadLog } from '../sanad/redact';
import assert from 'node:assert/strict';
import { memoryBriefDb } from './sanad-cv-brief-helpers';
import { validationMaster, validationBrief } from './sanad-cv-validation-helpers';
import { passingReviewGate } from './sanad-cv-review-helpers';
import { masterServices } from '../sanad/funnel/master-services';
import { initialFunnelState } from '../sanad/funnel/engine';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { saveMasterVersion, type MasterDoc } from '../sanad/cv/store';
import { finishMaster } from '../sanad/cv/master';
import { MASTER_REVIEW_MAX_PAGES } from '../sanad/cv/render-master';
import { expectedPrintedStrings, expectedPrintedIdentifiers } from '../sanad/cv/validate-cv';
import type { TailoredSelection } from '../sanad/cv/tailor-code';
import { tailorFromMaster } from '../sanad/cv/tailor-code';
import { validateComposed } from '../sanad/cv/validate';
import { composed } from '../sanad/cv/segments';
import { exactSubjectSpan } from '../sanad/cv/job-brief';

async function main() {
  const mem = memoryBriefDb(), master = validationMaster(), blobStore = memoryBlobStore();
  const doc: MasterDoc = { convId: 'master', subjectId: 'synthetic-subject', current: master, status: 'draft',
    approval: null, pdf: null, answers: {}, history: [], createdAtMs: 1, updatedAtMs: 1 };
  const state = initialFunnelState({ nowMs: 1 }); state.master = { hash: master.hash, version: 1, status: 'awaiting', failures: 0, editRounds: 0 };
  mem.put('sanad_cv_masters/master', { ...doc }); mem.put('sanad_conversations/master', { state });
  let gates = 0;
  const services = masterServices({ db: mem.db, convId: 'master', subjectId: doc.subjectId, env: {}, nowMs: 10,
    numberHash: 'synthetic', blobStore, moderatorActive: async () => true,
    renderMaster: async () => ({ pdf: Uint8Array.of(1), pages: 1 }), gate: async (bytes, opts) => {
      gates++; assert.equal(bytes.length, 1);
      const selection = { masterHash: master.hash, masterVersion: 1, sections: master.sections } as TailoredSelection;
      assert.deepEqual(opts.strings, expectedPrintedStrings(master, selection, master.lang === 'en' ? 'en' : 'ar'));
      assert.deepEqual(opts.identifiers, expectedPrintedIdentifiers(master, selection, master.lang === 'en' ? 'en' : 'ar'));
      assert.equal(opts.maxPages, MASTER_REVIEW_MAX_PAGES);
      return { ...await passingReviewGate(bytes, opts), ok: false, problems: ['poppler:engine_error'] };
    } }, () => { throw new Error('No provider should run'); });
  assert.deepEqual(await services.buildMaster({ pool: 'paid', dataClass: 'customer' }), { ok: false, error: 'master_pdf_gate' }, 'D1-master-PDF-both-gates');
  assert.equal(gates, 1); assert.equal(blobStore.calls.put.length, 0, 'D1-failed-gate-never-stored-or-attached');
  assert.equal(mem.data('sanad_cv_masters/master')?.pdf, null);

  const corrected = structuredClone(master); corrected.version = 2;
  // Planted customer correction: Add AutoCAD. This is the already-saved v2 after a turn crash.
  if (!corrected.clauses.some(c => c.text === 'AutoCAD')) {
    corrected.clauses.push({ id: 'c999', text: 'AutoCAD', kind: 'skill', lang: 'en', origin: 'customer_edit', verbatim: true });
    corrected.sections.skills.push('c999');
  }
  finishMaster(corrected);
  const saved = await saveMasterVersion(mem.db, 'master', doc.subjectId, corrected,
    { expectedVersion: 1, nowMs: 11, origin: 'customer_edit', inboundId: 'Add-AutoCAD' });
  assert(saved.ok);
  const repeated = await saveMasterVersion(mem.db, 'master', doc.subjectId, { ...corrected, version: 3 },
    { expectedVersion: 2, nowMs: 12, origin: 'customer_edit', inboundId: 'Add-AutoCAD' });
  assert(repeated.ok); assert.equal(repeated.doc.current.version, 2, 'D3-inbound-idempotent-version');
  const pdf = { fileId: 'synthetic-private-file', sha256: 'a'.repeat(64), pages: 1, lang: 'en' as const, masterHash: corrected.hash };
  mem.put('sanad_cv_masters/master', { ...saved.doc, pdf });
  mem.put(`sanad_files/${pdf.fileId}`, { status: 'active', subjectKey: doc.subjectId, sha256: pdf.sha256 });
  const replay = await services.correctMaster({ text: 'Add AutoCAD', inboundId: 'Add-AutoCAD' });
  assert(replay.ok); assert.equal(replay.version, 2, 'D3-redelivery-skips-correction-provider');
  assert.equal(gates, 1);

  const brief = { ...validationBrief(3), subjectInstruction: 'Use exactly [ACC-24] as the subject.',
    requestedFields: [{ kind: 'code' as const, label: 'Quote code ACC-24', value: '15000' }] };
  const selection = tailorFromMaster(master, brief, { years: 5 });
  const validate = (text: string, field: 'subject' | 'code', postText: string) => validateComposed({
    composed: composed([{ kind: 'job', field, text }]), master, selection, brief, postText, answers: {}, years: 5 });
  assert(!validate('15000', 'code', 'Quote code ACC-24. Salary budget 15000 EGP.').ok, 'F2-validator-code-bound-to-instruction');
  assert(exactSubjectSpan(brief.subjectInstruction, '[ACC-24]'));
  assert(validate('[ACC-24]', 'subject', brief.subjectInstruction).ok, 'F4-subject-preserves-brackets');
  assert(!validate('ACC-24', 'subject', brief.subjectInstruction).ok, 'F4-validator-rejects-lost-brackets');
  sanadLog.info('test', 'Passed D1 master gate, D3 correction replay, F2 code binding and F4 exact subject provenance');
}
main().catch(() => { sanadLog.error('test', 'Review round 1 unit suite failed'); process.exitCode = 1; });
