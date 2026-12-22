import { extractMasterCv } from '../cv/extract-master';
import { missingCore } from '../cv/gaps';
import { suggestMaster } from '../cv/suggest';
import { polishMasterCv } from '../cv/polish';
import { normalizeVerbatim } from '../cv/verbatim';
import { applyInterviewCorrection, applyMasterCorrection } from '../cv/correct-master';
import { finishMaster } from '../cv/master';
import { checkCvPdf, presetLabels } from '../cv/pdf-gate';
import { expectedPrintedStrings, expectedPrintedIdentifiers } from '../cv/validate-cv';
import type { TailoredSelection } from '../cv/tailor-code';
import { MASTER_REVIEW_MAX_PAGES, renderMasterPdf } from '../cv/render-master';
import { currentMasterEmployers, masterMatchFacts } from './profile';
import { approveMaster, readMaster, saveMasterVersion, type MasterDoc } from '../cv/store';
import { storeMasterPdf } from '../cv/store-pdf';
import { SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import type { MasterCv } from '../cv/types';
import type { ExtractDeps } from './extract';
import { isSyntheticFixtureText } from './fixtures';
import { MASTER_CAPTION } from './copy';
import { sanadLog } from '../redact';
import type { FunnelServicesContext } from './services';
import type { Conversation } from './store';
import { FUNNEL_LIMITS, type FunnelServices, type FunnelState, type MasterReplyOutcome, type MasterDraftOutcome } from './types';

export type MasterRenderer = (master: MasterCv, opts: { lang: 'ar' | 'en'; years: number | null; nowMs: number }) =>
  Promise<{ pdf: Uint8Array; pages: number }>;

/** `extraction` is a thunk: paid providers are built only when a master call actually needs a model. */
export function masterServices(ctx: FunnelServicesContext, extractionDeps: () => ExtractDeps):
Pick<FunnelServices, 'buildMaster' | 'correctMaster' | 'approveMaster' | 'masterApproved' | 'buildMasterDraft' | 'correctMasterDraft' | 'readMasterDraft' | 'renderCurrent' | 'suggestMaster' | 'polishMaster' | 'interviewReminded'> {
  const { db, convId, subjectId, nowMs, blobStore } = ctx;
  const state = async () => (await db.collection('sanad_conversations').doc(convId).get()).data()?.state as FunnelState | undefined;
  const failed = (error: string): Extract<MasterReplyOutcome, { ok: false }> => ({ ok: false,
    error: error === 'missing_item' || error === 'ambiguous_target' || error === 'budget_exhausted' || error === 'invalid_output' ? error : 'unavailable' });
  /** The review render and the PDF gate, shared by the review PDF and the polish check (#108). */
  async function renderChecked(master: MasterCv, years: number | null):
  Promise<{ ok: true; pdf: Uint8Array; pages: number; lang: 'ar' | 'en' } | { ok: false; missing: string[] }> {
    const lang = master.lang === 'en' ? 'en' : 'ar';
    const rendered = await (ctx.renderMaster ?? renderMasterPdf)(master, { lang, years, nowMs });
    const selection = { masterHash: master.hash, masterVersion: master.version, sections: master.sections } as TailoredSelection;
    const gate = await (ctx.gate ?? checkCvPdf)(rendered.pdf, {
      strings: expectedPrintedStrings(master, selection, lang),
      identifiers: expectedPrintedIdentifiers(master, selection, lang), labels: presetLabels(lang),
      maxPages: MASTER_REVIEW_MAX_PAGES,
    }).catch(() => { sanadLog.warn('master', 'pdf_gate_threw'); return null; });
    return gate?.ok ? { ok: true, pdf: rendered.pdf, pages: gate.pages, lang } : { ok: false, missing: gate?.missing ?? [] };
  }
  function cvHistory(doc: MasterDoc) {
    // Pre-history docs carry no history array.
    const history = doc.history ?? [];
    const start = history.map(h => h.origin).lastIndexOf('extracted');
    return history.slice(Math.max(0, start));
  }
  const hasPolish = (doc: MasterDoc) => doc.current.clauses.some(c => c.origin === 'sanad_polished');
  async function document(doc: MasterDoc, years: number | null, s: FunnelState | undefined): Promise<MasterReplyOutcome> {
    if (doc.subjectId !== subjectId) return failed('unavailable');
    let usablePdf = false;
    if (doc.pdf?.masterHash === doc.current.hash) {
      const [file, subject] = await Promise.all([db.collection(SANAD_FILES_COLLECTION).doc(doc.pdf.fileId).get(),
        db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId).get()]);
      if (subject.data()?.revoked) return failed('unavailable');
      usablePdf = file.data()?.status === 'active' && file.data()?.subjectKey === subjectId && file.data()?.sha256 === doc.pdf.sha256;
    }
    if (!usablePdf) {
      const checked = await renderChecked(doc.current, years);
      if (!checked.ok) return { ok: false, error: 'master_pdf_gate' };
      const stored = await storeMasterPdf({ db, store: blobStore }, convId,
        { masterHash: doc.current.hash, pdf: checked.pdf, pages: checked.pages, lang: checked.lang, nowMs });
      if (!stored.ok) return failed(stored.error);
      doc = stored.doc;
    }
    // The engine asks for these once, before the first approval offer (owner decision Dec 9).
    const missingContact = (['email', 'phone'] as const).filter(kind => !doc.current.sections.contact[kind]);
    // An attached PDF for this version may be a gate result still waiting for its first dispatch.
    const offered = s?.master?.offered;
    const polished = hasPolish(doc) && !cvHistory(doc).some(h => h.hadPdf)
      && (offered?.interviewQuestion || offered?.version !== doc.current.version);
    return { ok: true, ...(polished ? { polished: true } : {}), version: doc.current.version, hash: doc.current.hash, missingCore: missingCore(doc.current),
      document: { fileId: doc.pdf!.fileId, fileName: 'Sanad-CV.pdf', mimeType: 'application/pdf', caption: MASTER_CAPTION },
      ...(missingContact.length ? { missingContact } : {}) };
  }
  type PolishSave = { ok: true; doc: MasterDoc; polished: boolean; counts?: Record<string, number> } | { ok: false };
  async function polish(old: MasterDoc, years: number | null): Promise<PolishSave> {
    const unchanged = { ok: true, doc: old, polished: false } as const;
    if (hasPolish(old) || cvHistory(old).some(h => h.origin === 'sanad_polished')) return unchanged;
    const r = await polishMasterCv(extractionDeps(), old.current, years);
    if (!r) return unchanged;
    const { violations, repaired } = r.report;
    const counts = (master: MasterCv) => {
      const kept = master.clauses.filter(c => c.origin === 'sanad_polished');
      const bullets = kept.filter(c => c.kind === 'exp_bullet').length;
      return { repaired, rejected: Object.values(violations).reduce((a, b) => a + b, 0),
        headline: kept.filter(c => c.kind === 'headline').length, summary: kept.filter(c => c.kind === 'summary').length,
        bullets, fallbacks: master.clauses.filter(c => c.kind === 'exp_bullet').length - bullets };
    };
    // #108: the polished draft passes the same PDF gate before it replaces the draft. Arabic lines that repeat a
    // mixed Arabic/Latin name can fail the gate's text layer, so a failure drops the lines the gate could not read
    // (and lines sharing their words), then every new headline/summary line, then gives up. A polish never hands
    // the customer to a human: the unpolished draft goes to the review as before.
    const missing: string[] = [], tried = new Set<string>();
    const key = (text: string) => normalizeVerbatim(text).split(' ').filter(w => w.length >= 5);
    const touches = (text: string) => { const own = new Set(key(text));
      return missing.some(m => m === text || key(m).some(w => own.has(w))); };
    const attempts = [() => r.master, () => r.variant?.(line => touches(line.text)) ?? null,
      () => r.variant?.(line => line.kind !== 'bullet' || touches(line.text)) ?? null];
    for (const [i, attempt] of attempts.entries()) {
      const candidate = attempt();
      if (!candidate || tried.has(candidate.hash) || candidate.hash === old.current.hash) continue;
      tried.add(candidate.hash);
      const checked = await renderChecked(candidate, years).catch(() => null);
      if (!checked) continue;
      if (!checked.ok) { missing.push(...checked.missing); continue; }
      const saved = await saveMasterVersion(db, convId, subjectId, candidate, { expectedVersion: old.current.version, nowMs,
        origin: 'sanad_polished', ...(old.interviewDraft ? { interviewDraft: true } : {}) });
      if (!saved.ok) return { ok: false };
      // Reuse the checked PDF in both flows. Attachment failure leaves a retryable saved polish.
      const attached = await storeMasterPdf({ db, store: blobStore }, convId,
        { masterHash: candidate.hash, pdf: checked.pdf, pages: checked.pages, lang: checked.lang, nowMs }).catch(() => null);
      return { ok: true, doc: attached?.ok ? attached.doc : saved.doc, polished: true,
        counts: { ...counts(saved.doc.current), ...(i ? { gateFallback: i } : {}) } };
    }
    return { ...unchanged, counts: { ...counts(old.current), gateFailed: 1 } };
  }
  async function build({ dataClass, source, years: confirmedYears }: Parameters<FunnelServices['buildMaster']>[0], draft = false): Promise<MasterReplyOutcome | MasterDraftOutcome> {
    const conversation = (await db.collection('sanad_conversations').doc(convId).get()).data() as Conversation | undefined;
    const s = conversation?.state, stored = await readMaster(db, convId);
    const old = stored && stored.subjectId !== subjectId && conversation?.subjectId === subjectId
      && conversation.revokedSubjects?.includes(stored.subjectId) ? null : stored;
    // An explicit upload can arrive before the conversation snapshot is persisted.
    const profileSourceId = (source ?? s?.cvSource)?.at(-1)?.inboundId;
    const freshCard = !source && !!profileSourceId && old?.profileSourceId !== profileSourceId
      && !s?.master?.version && !s?.master?.editRounds;
    if (draft && old && !freshCard && !source) return old.subjectId === subjectId ? { ok: true, master: old.current,
      eligible: old.interviewDraft === true && !s?.master?.version } : failed('unavailable');
    const years = confirmedYears !== undefined ? confirmedYears : s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null;
    // Re-send the authoritative version on a stale approval or failed first PDF render.
    // The latter already saved the replayed content, but has not offered its hash yet.
    if (!freshCard && !source && old?.subjectId === subjectId
      && (s?.master?.hash || profileSourceId && old.profileSourceId === profileSourceId
        || s?.master?.status === 'failed' && !old.pdf)) return document(old, years, s);
    const parts = source ?? s?.cvSource;
    if (!parts?.length) return { ok: false, error: 'no_source' };
    const publicFixture = s?.synthetic && parts.every(p => p.kind === 'text' && p.text && isSyntheticFixtureText(p.text));
    const extracted = await extractMasterCv(extractionDeps(), parts, { dataClass: dataClass === 'public' && publicFixture ? 'public' : 'customer' });
    if (!extracted.ok) return failed(extracted.error);
    let master = extracted.master;
    // A saved first extraction is the replay marker, even if PDF rendering later fails.
    if (freshCard || (!source && !old && !s?.master?.version && !s?.master?.editRounds)) {
      for (const text of (s?.profileCorrections ?? []).slice(0, FUNNEL_LIMITS.maxSavedCorrections)) {
        try {
          const replay = await applyMasterCorrection(extractionDeps(), master, text.slice(0, FUNNEL_LIMITS.maxCorrectionChars), { dataClass: 'customer' });
          if (replay.ok) master = replay.master;
        } catch { /* Best effort only; no customer text or provider errors are logged. */ }
      }
    }
    // Replays are one atomic extracted version, not separately persisted versions.
    master = finishMaster({ ...master, version: (old?.current.version ?? 0) + 1 });
    const saved = await saveMasterVersion(db, convId, subjectId, master,
      { expectedVersion: old?.current.version ?? null, nowMs, origin: 'extracted', ...(profileSourceId ? { profileSourceId } : {}), ...(draft ? { interviewDraft: true } : {}) });
    if (!saved.ok) return failed(saved.error);
    if (draft) return { ok: true, master: saved.doc.current, eligible: true };
    const result = await polish(saved.doc, years);
    if (!result.ok) return failed('unavailable');
    const reply = await document(result.doc, years, s);
    return reply.ok && result.counts ? { ...reply, polishCounts: result.counts } : reply;
  }
  return {
    async buildMaster(opts) {
      const r = await build(opts);
      return r.ok && 'master' in r ? failed('unavailable') : r;
    },
    async buildMasterDraft(opts) {
      const r = await build({ ...opts, pool: 'paid' }, true);
      return r.ok && !('master' in r) ? failed('unavailable') : r;
    },
    async readMasterDraft() {
      const doc = await readMaster(db, convId);
      return doc?.subjectId === subjectId ? { ok: true, master: doc.current } : failed('unavailable');
    },
    async correctMasterDraft(input) {
      const old = await readMaster(db, convId);
      if (!old || old.subjectId !== subjectId) return failed('unavailable');
      if (old.sourceInboundId === input.inboundId) return { ok: true, master: old.current };
      const r = await applyInterviewCorrection(extractionDeps(), old.current, input);
      if (!r.ok) return failed(r.error);
      const saved = await saveMasterVersion(db, convId, subjectId, r.master, { expectedVersion: old.current.version,
        nowMs, origin: input.approvedLines ? 'customer_approved' : 'customer_edit', inboundId: input.inboundId, interviewDraft: true });
      return saved.ok ? { ok: true, master: saved.doc.current } : failed(saved.error);
    },
    async suggestMaster(gap, years) {
      const old = await readMaster(db, convId);
      return old?.subjectId === subjectId ? suggestMaster(extractionDeps(), old.current, gap, years) : null;
    },
    async polishMaster(years) {
      const old = await readMaster(db, convId);
      if (old?.subjectId !== subjectId) return { ok: false };
      const result = await polish(old, years);
      if (!result.ok) return result;
      const { doc: _doc, ...outcome } = result;
      return outcome;
    },
    async interviewReminded() {
      return !(await db.collection('sanad_master_reminders').where('convId', '==', convId).limit(1).get()).empty;
    },
    async renderCurrent() {
      const old = await readMaster(db, convId), s = await state();
      return old?.subjectId === subjectId ? document(old, s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null, s) : failed('unavailable');
    },
    async correctMaster({ text, inboundId, dutyExperienceId }) {
      const old = await readMaster(db, convId), s = await state();
      if (!old || old.subjectId !== subjectId) return failed('unavailable');
      if (old.sourceInboundId === inboundId) return document(old, s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null, s);
      const corrected = await applyMasterCorrection(extractionDeps(), old.current, text, { dataClass: 'customer', dutyExperienceId });
      if (!corrected.ok) {
        const { error } = corrected;
        return error === 'precheck' || error === 'unreadable' || error === 'no_change' ? { ok: false, error } : failed(error);
      }
      const followUp = { ...(corrected.languageAsk ? { languageAsk: corrected.languageAsk } : {}),
        ...(corrected.unapplied ? { unapplied: corrected.unapplied } : {}) };
      if (corrected.master.hash === old.current.hash) {
        if (corrected.dutyChoices) return { ok: false, error: 'ambiguous_target', dutyChoices: corrected.dutyChoices };
        return { ok: false, error: corrected.languageAsk ? 'language_mismatch' : 'no_change', ...followUp };
      }
      const saved = await saveMasterVersion(db, convId, subjectId, corrected.master,
        { expectedVersion: old.current.version, nowMs, origin: 'customer_edit', inboundId });
      if (!saved.ok) return failed(saved.error);
      const reply = await document(saved.doc, s?.profileConfirmedAtMs != null ? s.profile?.years ?? null : null, s);
      return reply.ok ? { ...reply, changes: corrected.changes, ...(corrected.translated ? { translated: corrected.translated } : {}), ...followUp } : reply;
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
        ? { hash: doc.current.hash, version: doc.current.version,
          currentEmployers: currentMasterEmployers(doc.current.sections.experiences), matchFacts: masterMatchFacts(doc.current) } : null;
    },
  };
}
