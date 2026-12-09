import { extractMasterCv } from '../cv/extract-master';
import { applyMasterCorrection } from '../cv/correct-master';
import { finishMaster } from '../cv/master';
import { checkCvPdf, presetLabels } from '../cv/pdf-gate';
import { expectedPrintedStrings, expectedPrintedIdentifiers } from '../cv/validate-cv';
import type { TailoredSelection } from '../cv/tailor-code';
import { MASTER_REVIEW_MAX_PAGES, renderMasterPdf } from '../cv/render-master';
import { approveMaster, readMaster, saveMasterVersion, type MasterDoc } from '../cv/store';
import { storeMasterPdf } from '../cv/store-pdf';
import { SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import type { MasterCv } from '../cv/types';
import type { ExtractDeps } from './extract';
import { isSyntheticFixtureText } from './fixtures';
import { MASTER_CAPTION } from './copy';
import { sanadLog } from '../redact';
import type { FunnelServicesContext } from './services';
import { FUNNEL_LIMITS, type FunnelServices, type FunnelState, type MasterReplyOutcome } from './types';

export type MasterRenderer = (master: MasterCv, opts: { lang: 'ar' | 'en'; years: number | null; nowMs: number }) =>
  Promise<{ pdf: Uint8Array; pages: number }>;

/** `extraction` is a thunk: paid providers are built only when a master call actually needs a model. */
export function masterServices(ctx: FunnelServicesContext, extractionDeps: () => ExtractDeps):
Pick<FunnelServices, 'buildMaster' | 'correctMaster' | 'approveMaster' | 'masterApproved'> {
  const { db, convId, subjectId, nowMs, blobStore } = ctx;
  const state = async () => (await db.collection('sanad_conversations').doc(convId).get()).data()?.state as FunnelState | undefined;
  const failed = (error: string): MasterReplyOutcome => ({ ok: false,
    error: error === 'missing_item' || error === 'ambiguous_target' || error === 'budget_exhausted' || error === 'invalid_output' ? error : 'unavailable' });
  async function document(doc: MasterDoc, years: number | null): Promise<MasterReplyOutcome> {
    if (doc.subjectId !== subjectId) return failed('unavailable');
    let usablePdf = false;
    if (doc.pdf?.masterHash === doc.current.hash) {
      const [file, subject] = await Promise.all([db.collection(SANAD_FILES_COLLECTION).doc(doc.pdf.fileId).get(),
        db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId).get()]);
      if (subject.data()?.revoked) return failed('unavailable');
      usablePdf = file.data()?.status === 'active' && file.data()?.subjectKey === subjectId && file.data()?.sha256 === doc.pdf.sha256;
    }
    if (!usablePdf) {
      const lang = doc.current.lang === 'en' ? 'en' : 'ar';
      const rendered = await (ctx.renderMaster ?? renderMasterPdf)(doc.current, { lang, years, nowMs });
      const selection = { masterHash: doc.current.hash, masterVersion: doc.current.version,
        sections: doc.current.sections } as TailoredSelection;
      const gate = await (ctx.gate ?? checkCvPdf)(rendered.pdf, {
        strings: expectedPrintedStrings(doc.current, selection, lang),
        identifiers: expectedPrintedIdentifiers(doc.current, selection, lang), labels: presetLabels(lang),
        maxPages: MASTER_REVIEW_MAX_PAGES,
      }).catch(() => { sanadLog.warn('master', 'pdf_gate_threw'); return null; });
      if (!gate?.ok) return { ok: false, error: 'master_pdf_gate' };
      const stored = await storeMasterPdf({ db, store: blobStore }, convId,
        { masterHash: doc.current.hash, pdf: rendered.pdf, pages: gate.pages, lang, nowMs });
      if (!stored.ok) return failed(stored.error);
      doc = stored.doc;
    }
    // The engine asks for these once, before the first approval offer (owner decision Dec 9).
    const missingContact = (['email', 'phone'] as const).filter(kind => !doc.current.sections.contact[kind]);
    return { ok: true, version: doc.current.version, hash: doc.current.hash,
      document: { fileId: doc.pdf!.fileId, fileName: 'Sanad-CV.pdf', mimeType: 'application/pdf', caption: MASTER_CAPTION },
      ...(missingContact.length ? { missingContact } : {}) };
  }
  return {
    async buildMaster({ dataClass, source, years: confirmedYears }) {
      const s = await state(), old = await readMaster(db, convId);
      const years = confirmedYears !== undefined ? confirmedYears : s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null;
      // Re-send the authoritative version on a stale approval or failed first PDF render.
      // The latter already saved the replayed content, but has not offered its hash yet.
      if (!source && old?.subjectId === subjectId && (s?.master?.hash || (s?.master?.status === 'failed' && !old.pdf))) return document(old, years);
      const parts = source ?? s?.cvSource;
      if (!parts?.length) return { ok: false, error: 'no_source' };
      const publicFixture = s?.synthetic && parts.every(p => p.kind === 'text' && p.text && isSyntheticFixtureText(p.text));
      const extracted = await extractMasterCv(extractionDeps(), parts, { dataClass: dataClass === 'public' && publicFixture ? 'public' : 'customer' });
      if (!extracted.ok) return failed(extracted.error);
      let master = extracted.master;
      // A saved first extraction is the replay marker, even if PDF rendering later fails.
      // Never replay into a replacement upload, a rebuild, or an already edited master.
      if (!old && !s?.master?.version && !s?.master?.editRounds) {
        for (const text of (s?.profileCorrections ?? []).slice(0, FUNNEL_LIMITS.maxEditRounds)) {
          try {
            const replay = await applyMasterCorrection(extractionDeps(), master, text.slice(0, FUNNEL_LIMITS.maxCorrectionChars), { dataClass: 'customer' });
            if (replay.ok) master = replay.master;
          } catch { /* Best effort only; no customer text or provider errors are logged. */ }
        }
      }
      // Replays are one atomic extracted version, not separately persisted versions.
      master = finishMaster({ ...master, version: (old?.current.version ?? 0) + 1 });
      const saved = await saveMasterVersion(db, convId, subjectId, master,
        { expectedVersion: old?.current.version ?? null, nowMs, origin: 'extracted' });
      return saved.ok ? document(saved.doc, years) : failed(saved.error);
    },
    async correctMaster({ text, inboundId }) {
      const old = await readMaster(db, convId), s = await state();
      if (!old || old.subjectId !== subjectId) return failed('unavailable');
      if (old.sourceInboundId === inboundId) return document(old, s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null);
      const corrected = await applyMasterCorrection(extractionDeps(), old.current, text, { dataClass: 'customer' });
      if (!corrected.ok) return failed(corrected.error);
      if (corrected.master.hash === old.current.hash && corrected.languageAsk) return { ok: false, error: 'language_mismatch', languageAsk: corrected.languageAsk };
      const saved = await saveMasterVersion(db, convId, subjectId, corrected.master,
        { expectedVersion: old.current.version, nowMs, origin: 'customer_edit', inboundId });
      if (!saved.ok) return failed(saved.error);
      const reply = await document(saved.doc, s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null);
      return reply.ok ? { ...reply, changes: corrected.changes, ...(corrected.languageAsk ? { languageAsk: corrected.languageAsk } : {}) } : reply;
    },
    async approveMaster(opts) {
      const old = await readMaster(db, convId);
      if (old?.subjectId !== subjectId) return { ok: false, error: 'unavailable' };
      const r = await approveMaster(db, convId, { ...opts, nowMs });
      return r.ok ? { ok: true } : { ok: false, error: r.error === 'stale_hash' ? 'stale_hash' : 'unavailable' };
    },
    async masterApproved() {
      const doc = await readMaster(db, convId);
      if (doc?.subjectId !== subjectId || doc.status !== 'approved' || doc.approval?.hash !== doc.current.hash
        || doc.approval.version !== doc.current.version || doc.pdf?.masterHash !== doc.current.hash) return null;
      const [subject, file] = await Promise.all([db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId).get(),
        db.collection(SANAD_FILES_COLLECTION).doc(doc.pdf.fileId).get()]);
      return subject.data()?.revoked !== true && file.data()?.status === 'active' && file.data()?.subjectKey === subjectId
        && file.data()?.sha256 === doc.pdf.sha256
        ? { hash: doc.current.hash, version: doc.current.version } : null;
    },
  };
}
