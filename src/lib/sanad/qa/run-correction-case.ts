import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { SanadBlobStore } from '../storage/blob-store';
import { getSanadRuntime } from '../config';
import { simIdentity } from '../funnel/sim-api';
import { initialFunnelState } from '../funnel/engine';
import { runFunnelTurn, resetSimConversation } from '../funnel/runner';
import { conversationRef, ensureConversation, SANAD_FUNNEL_EVENTS_COLLECTION, SANAD_HANDOFFS_COLLECTION } from '../funnel/store';
import { CONSENT_NOTICE_VERSION, APPLY_CONSENT_VERSION } from '../funnel/types';
import { approveMaster, readMaster, saveMasterVersion } from '../cv/store';
import { storeMasterPdf } from '../cv/store-pdf';
import { renderMasterPdf, MASTER_REVIEW_MAX_PAGES } from '../cv/render-master';
import { checkCvPdf, presetLabels } from '../cv/pdf-gate';
import { expectedPrintedIdentifiers, expectedPrintedStrings } from '../cv/validate-cv';
import type { TailoredSelection } from '../cv/tailor-code';
import { sanadLog } from '../redact';
import { startingMaster, type CorrectionCase, type Section } from './correction-corpus';
import { changedItems, scoreCorrection, sectionSnapshot, type CorrectionObservation } from './score-correction';
import { qaProviders } from './providers';
import { providerRefusal } from '../llm/types';

class QaSetupStopped extends Error {}

export async function runCorrectionCase(deps: { db: Firestore; blobStore: SanadBlobStore }, test: CorrectionCase) {
  const nowMs = Date.now(), before = startingMaster(test.cv), label = `qa_${randomUUID()}`;
  // A new private sim identity for EVERY case, independent of operator/customer conversations.
  const sim = { staffUid: 'sanad-qa', label }, identity = simIdentity(sim.staffUid, label);
  const o: CorrectionObservation = { before, after: before, replies: [], handoff: false, gateProblems: [], events: [] };
  const ops: unknown[] = [], models = new Set<string>();
  const handoffDetails: { reason: string; priority: string; atMs: number }[] = [];
  let created = false;
  try {
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) { o.error = 'disabled'; throw new QaSetupStopped(); }
    const doc = await ensureConversation(deps.db, { ...identity, transport: 'sim', nowMs, synthetic: false, sim });
    created = true;
    const saved = await saveMasterVersion(deps.db, identity.convId, doc.subjectId, before,
      { expectedVersion: null, nowMs, origin: 'extracted' });
    if (!saved.ok) throw new Error('seed_failed');
    // Establish a genuinely approved starting master with the code's existing PDF/storage fences.
    const lang = before.lang === 'en' ? 'en' : 'ar';
    const rendered = await renderMasterPdf(before, { lang, years: null, nowMs });
    const selection = { masterHash: before.hash, masterVersion: before.version, sections: before.sections } as TailoredSelection;
    const seedGate = await checkCvPdf(rendered.pdf, { strings: expectedPrintedStrings(before, selection, lang),
      identifiers: expectedPrintedIdentifiers(before, selection, lang), labels: presetLabels(lang), maxPages: MASTER_REVIEW_MAX_PAGES });
    if (!seedGate.ok) { o.gateProblems.push(...seedGate.problems); o.error = 'seed_gate_failed'; throw new QaSetupStopped(); }
    const pdf = await storeMasterPdf({ db: deps.db, store: deps.blobStore }, identity.convId,
      { masterHash: before.hash, pdf: rendered.pdf, pages: seedGate.pages, lang, nowMs });
    if (!pdf.ok) throw new Error('seed_failed');
    const approved = await approveMaster(deps.db, identity.convId, { hash: before.hash, inboundId: 'qa-seed', nowMs }, deps.blobStore);
    if (!approved.ok) throw new Error('seed_failed');
    const state = initialFunnelState({ nowMs, synthetic: false });
    state.stage = 'cv_review'; state.owner = 'sanad';
    state.paid = { activationId: 'qa-seed', atMs: nowMs, by: 'sanad-qa' };
    state.consent = { version: CONSENT_NOTICE_VERSION, atMs: nowMs, inboundId: 'qa-seed', reply: 'موافق' };
    state.applyConsent = { version: APPLY_CONSENT_VERSION, atMs: nowMs, inboundId: 'qa-seed', reply: 'موافق', decision: 'granted' };
    state.master = { status: 'editing', hash: before.hash, version: before.version,
      offered: { hash: before.hash, version: before.version, sentAtMs: nowMs }, editRounds: 0, failures: 0 };
    await conversationRef(deps.db, identity.convId).update({ state });
    let modelError: string | null = null, modelRequested = false;
    const providers = qaProviders(deps.db, process.env, (model, json) => {
      models.add(model);
      if (json && typeof json === 'object' && 'ops' in json) ops.push((json as { ops: unknown }).ops);
    }, code => { modelError = code; });
    const turn = await runFunnelTurn({ ...deps, runtime, nowMs: nowMs + 1,
      llm: { providersFor: () => { modelRequested = true; return providers; }, transcribersFor: () => [] },
      gate: async (bytes, expectation) => {
        try {
          const gate = await checkCvPdf(bytes, expectation);
          if (!gate.ok) o.gateProblems.push(...gate.problems);
          return gate;
        } catch { o.gateProblems.push('engine_error'); throw new Error('gate_failed'); }
      },
    }, { ...identity, transport: 'sim', synthetic: false, sim,
      input: { kind: 'inbound', adLead: false, message: { id: 'qa-request', atMs: nowMs + 1,
        kind: 'text', file: null, text: test.request } } });
    o.after = (await readMaster(deps.db, identity.convId))?.current ?? before;
    if (modelError) o.error = modelError;
    if (modelRequested && !providers.some(p => providerRefusal(p, 'customer', process.env) === null)) o.error = 'no_provider';
    if (turn.status !== 'ok') o.error = turn.status;
    else { o.replies = turn.replies; o.handoff = !!turn.handoff; }
    const [events, handoffs] = await Promise.all([
      deps.db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).where('convId', '==', identity.convId).get(),
      deps.db.collection(SANAD_HANDOFFS_COLLECTION).where('convId', '==', identity.convId).get(),
    ]);
    o.events = events.docs.map(d => ({ name: d.data().name, ...(d.data().meta ? { meta: d.data().meta } : {}) }));
    o.handoff ||= !handoffs.empty;
    handoffDetails.push(...handoffs.docs.map(d => ({ reason: d.data().reason, priority: d.data().priority, atMs: d.data().atMs })));
  } catch (error) {
    if (!(error instanceof QaSetupStopped)) { o.error = 'correction_failed'; sanadLog.error('qa', 'correction_failed'); }
  } finally {
    if (created) {
      try { await resetSimConversation(deps.db, deps.blobStore, identity.convId); }
      catch { o.error = 'cleanup_failed'; sanadLog.error('qa', 'cleanup_failed'); }
    }
  }
  return result();

  function result() {
    return { kind: 'correction' as const, id: test.id, ...scoreCorrection(test, o),
      replies: o.replies.map(r => r.kind === 'text' ? r : { kind: 'document', caption: r.caption }),
      ops, changedItems: Object.fromEntries((Object.keys(before.sections) as Section[])
        .filter(s => sectionSnapshot(before, s) !== sectionSnapshot(o.after, s))
        .map(s => [s, changedItems(before, o.after, s)])),
      events: o.events, handoffs: handoffDetails, models: [...models], timings: { totalMs: Date.now() - nowMs } };
  }
}
