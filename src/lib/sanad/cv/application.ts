/** Inert Phase J boundary. Blob uploads are staged; only a fenced transaction can publish a record. */
import { createHash, randomUUID } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { ALLOC_COL, type Allocation } from '../alloc/types';
import { conversationRef, type Conversation } from '../funnel/store';
import { storeFile, purgeFile, SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import type { SanadBlobStore } from '../storage/blob-store';
import { buildJobBrief, jobTextHash, type BriefDeps } from './job-brief';
import { SANAD_CV_MASTERS_COLLECTION, readMaster, type MasterDoc } from './store';
import type { MasterCv } from './types';
import { canonical } from './master';
import { tailorFromMaster, trimForPages, refreshSelection } from './tailor-code';
import { renderTailoredPdf, maxPagesFor } from './render-master';
import { checkCvPdf, presetLabels } from './pdf-gate';
import { validateTailoredCv, expectedPrintedStrings } from './validate-cv';
import { validateComposed } from './validate';
import { jobCoverage } from './coverage';
import { composeEmail, compositionLanguage, usableClause } from './email';
import { composeKit } from './kit';
import { answerRequestedFields, requestedAnswerValues } from './requested';
import type { ComposedText } from './segments';
import { selectedClauseIds } from './job-vocabulary';
import { MODEL_LAYER_PROMPT_VERSION, readModelLayerEnabled, runOrReuseModelLayer, type ModelLayerResult } from './model-layer';
import { attachModelPieces } from './model-piece';
import { approvedMasterTranslations } from './translate';
import type { SanadLlmProvider } from '../llm/types';

export const SANAD_TAILORED_COLLECTION = 'sanad_tailored';
export interface TailoredRecord {
  /** Approval snapshot used for translated output; review edits invalidate reads immediately. */
  translationHash?: string | null;
  modelLayer?: (ModelLayerResult & { promptVersion: string; selectionHash: string;
    decisions: Record<string, { status: 'used' | 'fell_back'; violations: string[] }> }) | null;
  applicationId: string; allocId: string; allocVersion: number; convId: string; scope: 'live' | 'test';
  channel: 'email' | 'kit'; postingId: string; vacancyId: string;
  masterVersion: number; masterHash: string; briefTextHash: string; selectionHash: string;
  cv: { fileId: string; sha256: string; pages: number; lang: 'ar' | 'en'; gate: Awaited<ReturnType<typeof checkCvPdf>> } | null;
  email: { subject: ComposedText; body: ComposedText; words: number } | null;
  kit: { cover: ComposedText; applyUrl: string } | null;
  validation: { validatorVersion: string; ok: boolean; violations: unknown[]; atMs: number } | null;
  coverage: { before: unknown; after: unknown };
  status: 'ready' | 'blocked' | 'needs_answer' | 'needs_translation' | 'needs_review' | 'stale';
  reasons: string[]; needsAnswer: { kind: string; label: string }[];
  reviewReasons: ('first_three' | 'master_unverified' | 'translation')[];
  contentHash: string;
  approval: { contentHash: string; atMs: number; by: 'customer' | 'autopilot' | 'reviewer' } | null;
  createdAtMs: number; updatedAtMs: number;
  /** Internal input fence and erasure ownership; not employer-facing. */
  inputHash: string; subjectId: string;
}
type Stored = TailoredRecord & { preparation?: { token: string; untilMs: number } };
export interface ApplicationDeps extends BriefDeps {
  modelProviders?: readonly SanadLlmProvider[];
  db: Firestore; blobStore: SanadBlobStore; clock?: () => number;
  /** Local deterministic seams: emulator tests never start Chromium or call a provider. */
  buildBrief?: typeof buildJobBrief; render?: typeof renderTailoredPdf; gate?: typeof checkCvPdf;
}
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export function applicationContentHash(record: Pick<TailoredRecord, 'email' | 'kit' | 'cv'>): string {
  return sha(canonical({ subject: record.email?.subject.text ?? '', body: record.email?.body.text ?? '',
    cover: record.kit?.cover.text ?? '', cv: record.cv?.sha256 ?? '', applyUrl: record.kit?.applyUrl ?? '' }));
}
function target(db: Firestore, applicationId: string) {
  if (!/^[A-Za-z0-9_-]{1,240}$/.test(applicationId)) throw new Error('Invalid application id');
  return db.collection(SANAD_TAILORED_COLLECTION).doc(applicationId);
}
export async function readTailored(db: Firestore, applicationId: string, { master }: { master: MasterCv }): Promise<TailoredRecord | null> {
  const stored = (await target(db, applicationId).get()).data() as Stored | undefined;
  if (!stored) return null;
  const { preparation: _lease, ...record } = stored;
  if (record.masterHash !== master.hash) return { ...record, status: 'stale', approval: null, reasons: ['master_changed'] };
  if (record.translationHash && record.cv) {
    try {
      const doc = await readMaster(db, record.convId);
      const translations = doc?.current.hash === master.hash ? approvedMasterTranslations(doc, record.cv.lang) : {};
      if (sha(canonical(translations)) === record.translationHash) return record;
    } catch { /* Unreadable approval never grants a translated output. */ }
    return { ...record, status: 'needs_translation', approval: null, cv: null, email: null, kit: null,
      validation: record.validation ? { ...record.validation, ok: false } : null, reasons: ['translation_changed'] };
  }
  return record;
}
/** Only the fields that define WHAT is prepared. Delivery/approval timestamps change often (Phase J) and must
 * neither block a preparation nor force a re-render that would drop an approval of identical content. */
const allocInput = (a: Allocation | undefined) => a ? { applicationId: a.applicationId, version: a.version,
  channel: a.channel, sourcePostingId: a.sourcePostingId, vacancyId: a.vacancyId, convId: a.convId, scope: a.scope,
  preparable: ['reserved', 'authorised'].includes(a.state) } : null;
const conversationInput = (c: Conversation | undefined) => c ? { subjectId: c.subjectId,
  years: c.state.profile?.years ?? null, answers: c.state.onboarding?.answers ?? {},
  erased: c.state.erasureRequestedAtMs, stopped: c.state.stoppedAtMs, purge: c.purge } : null;

export async function prepareApplication(deps: ApplicationDeps, { allocId, nowMs }: { allocId: string; nowMs: number }): Promise<TailoredRecord> {
  if (!/^[A-Za-z0-9_-]{1,240}$/.test(allocId)) throw new Error('Invalid allocation id');
  const { db } = deps, allocRef = db.collection(ALLOC_COL.allocations).doc(allocId);
  const allocSnap = await allocRef.get(), alloc = allocSnap.data() as Allocation | undefined;
  if (!alloc || !['reserved', 'authorised'].includes(alloc.state)) throw new Error('Allocation not preparable');
  const convRef = conversationRef(db, alloc.convId), masterRef = db.collection(SANAD_CV_MASTERS_COLLECTION).doc(alloc.convId);
  const postRef = db.collection('sanad_postings').doc(alloc.sourcePostingId), ref = target(db, alloc.applicationId);
  const [convSnap, masterSnap, postSnap, modelLayerEnabled] = await Promise.all([convRef.get(), masterRef.get(), postRef.get(), readModelLayerEnabled(db)]);
  const conv = convSnap.data() as Conversation | undefined, doc = masterSnap.data() as MasterDoc | undefined, post = postSnap.data();
  const master = doc?.current, years = conv?.state.profile?.years ?? null, answers = conv?.state.onboarding?.answers ?? {};
  const subjectId = conv?.subjectId ?? '', token = randomUUID();
  const record: TailoredRecord = { applicationId: alloc.applicationId, allocId, allocVersion: alloc.version, convId: alloc.convId,
    scope: alloc.scope, channel: alloc.channel, postingId: alloc.sourcePostingId, vacancyId: alloc.vacancyId,
    masterVersion: master?.version ?? 0, masterHash: master?.hash ?? '', briefTextHash: '', selectionHash: '',
    cv: null, email: null, kit: null, validation: null, coverage: { before: null, after: null }, status: 'ready',
    reasons: [], needsAnswer: [], reviewReasons: [], contentHash: '', approval: null, inputHash: '', subjectId,
    createdAtMs: nowMs, updatedAtMs: nowMs, modelLayer: null, translationHash: null };
  const block = (...reasons: string[]) => { record.status = 'blocked'; record.reasons.push(...reasons); };
  const isBlocked = () => record.status === 'blocked';
  let brief: Awaited<ReturnType<typeof buildJobBrief>> | undefined;
  let selection: ReturnType<typeof tailorFromMaster> | undefined;
  try {
    if (!master || doc?.status !== 'approved' || doc.approval?.hash !== master.hash || doc.approval.version !== master.version)
      block('master_not_approved');
    else if (!conv || subjectId !== doc.subjectId || conv.purge || conv.state.erasureRequestedAtMs !== null) block('subject_unavailable');
    else if (conv.state.stoppedAtMs !== null) block('stopped');
    else {
      brief = await (deps.buildBrief ?? buildJobBrief)(deps, alloc.sourcePostingId, { nowMs });
      record.briefTextHash = brief.textHash;
      if (!post || brief.textHash !== jobTextHash(post.description)) block('posting_changed');
      else if (alloc.channel === 'email' && !brief.parseOk) block('brief_unparsed');
      else {
        selection = tailorFromMaster(master, brief, { years });
        // Preparation targets the employer's language even when the copy-only layer preferred the master language.
        selection.lang = compositionLanguage(brief); refreshSelection(selection, master); record.selectionHash = selection.hash;
        record.coverage.before = jobCoverage(master, master.sections, brief);
      }
    }
  } catch { block('prepare_error'); }
  // Includes metadata, answers, all brief fields and the clock-dependent page rule, not merely description hashes.
  record.inputHash = sha(canonical({ version: 'application-v1', alloc: allocInput(alloc), master: doc ?? null, post: post ?? null,
    conversation: conversationInput(conv), brief: brief ?? null, selection: selection?.hash ?? null,
    modelLayerEnabled, promptVersion: MODEL_LAYER_PROMPT_VERSION,
    maxPages: master ? maxPagesFor(years, master, nowMs) : null }));
  const subjectRef = subjectId ? db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId) : null;
  // The claim overwrites the record with a placeholder; an approval survives only for byte-identical content.
  let priorApproval: TailoredRecord['approval'] = null, priorFileId: string | null = null;
  const claimed = await db.runTransaction(async tx => {
    const [oldSnap, currentAlloc, currentMaster, currentConv, currentPost, subject] = await Promise.all([
      tx.get(ref), tx.get(allocRef), tx.get(masterRef), tx.get(convRef), tx.get(postRef), subjectRef ? tx.get(subjectRef) : Promise.resolve(null),
    ]);
    const old = oldSnap.data() as Stored | undefined;
    priorApproval = old?.approval ?? null; priorFileId = old?.cv?.fileId || null;
    if (canonical(allocInput(currentAlloc.data() as Allocation | undefined)) !== canonical(allocInput(alloc))
      || canonical(currentMaster.data() ?? null) !== canonical(doc ?? null)
      || canonical(conversationInput(currentConv.data() as Conversation | undefined)) !== canonical(conversationInput(conv))
      || canonical(currentPost.data() ?? null) !== canonical(post ?? null)) throw new Error('Application inputs changed');
    // Do not resurrect even a blocked record after the legal purge barrier has gone up.
    if (subject?.data()?.revoked) return { ...record, status: 'blocked' as const, reasons: ['subject_revoked'] };
    if (old && !old.preparation && old.inputHash === record.inputHash && old.contentHash === applicationContentHash(old)
      && (!old.approval || old.approval.contentHash === old.contentHash)) {
      const file = old.cv?.fileId ? (await tx.get(db.collection(SANAD_FILES_COLLECTION).doc(old.cv.fileId))).data() : null;
      if (old.status === 'blocked' || (old.validation?.ok && file?.status === 'active'
        && file.subjectKey === subjectId && file.sha256 === old.cv?.sha256)) return old;
    }
    if (old?.preparation && old.preparation.untilMs > (deps.clock?.() ?? nowMs)) throw new Error('Application preparation busy');
    if (modelLayerEnabled && old?.modelLayer && selection && old.modelLayer.selectionHash === selection.hash
      && old.modelLayer.promptVersion === MODEL_LAYER_PROMPT_VERSION) record.modelLayer = old.modelLayer;
    record.createdAtMs = old?.createdAtMs ?? nowMs;
    tx.set(ref, { ...record, status: 'blocked', reasons: ['preparing'], preparation: { token, untilMs: (deps.clock?.() ?? nowMs) + 90_000 } });
    return null;
  });
  if (claimed) return claimed;
  let uploaded: string | null = null, pdf: Uint8Array | null = null;
  try {
    if (!isBlocked() && master && brief && selection) {
      const approvedTranslations = approvedMasterTranslations(doc!, selection.lang);
      const missingTranslation = selection.needsTranslation.some(id => !approvedTranslations[id]);
      if (missingTranslation) {
        record.status = 'needs_translation'; record.reasons.push('translation');
      } else {
        record.translationHash = selection.needsTranslation.length ? sha(canonical(approvedTranslations)) : null;
        const codeSelectionHash = selection.hash;
        const model = await runOrReuseModelLayer({ db, env: deps.env, providers: deps.modelProviders ?? deps.providers,
          modelLayerEnabled, beforeAttempt: async () => {
            await db.runTransaction(async tx => {
              if ((await tx.get(ref)).data()?.preparation?.token !== token) throw new Error('Stale preparation fence');
              tx.update(ref, { modelLayer: { summary: null, bullets: {}, whyMe: null, attempts: [], usage: [],
                error: 'model_attempt_incomplete', promptVersion: MODEL_LAYER_PROMPT_VERSION, selectionHash: codeSelectionHash, decisions: {} } });
            });
          } }, { master, selection, brief, lang: selection.lang, approvedTranslations }, record.modelLayer);
        selection = attachModelPieces(selection, { promptVersion: MODEL_LAYER_PROMPT_VERSION,
          summary: model.summary, bullets: model.bullets, whyMe: model.whyMe }, master, brief, approvedTranslations);
        record.modelLayer = { ...model, promptVersion: MODEL_LAYER_PROMPT_VERSION, selectionHash: codeSelectionHash, decisions: {} };
        // Keep even rejected/empty attempts under the existing preparation fence before rendering.
        // A rendering failure or a later answer edit must not pay for the same selection again.
        await db.runTransaction(async tx => {
          if ((await tx.get(ref)).data()?.preparation?.token !== token) throw new Error('Stale preparation fence');
          tx.update(ref, { modelLayer: record.modelLayer });
        });
        const violations: unknown[] = [];
        let gate: Awaited<ReturnType<typeof checkCvPdf>> | null = null;
        // Initial render plus at most three trim/re-render attempts.
        for (let attempt = 0; attempt <= 3; attempt++) {
          const validation = validateTailoredCv({ master, selection, lang: selection.lang, approvedTranslations });
          violations.push(...validation.violations);
          if (!validation.ok) { block('validator'); break; }
          const rendered = await (deps.render ?? renderTailoredPdf)(master, selection, { years, nowMs, approvedTranslations });
          pdf = Uint8Array.from(rendered.pdf);
          gate = await (deps.gate ?? checkCvPdf)(pdf, { strings: expectedPrintedStrings(master, selection, selection.lang, approvedTranslations),
            labels: presetLabels(selection.lang), maxPages: maxPagesFor(years, master, nowMs) });
          const over = gate.pages > maxPagesFor(years, master, nowMs) || gate.problems.includes('too_many_pages');
          const problems = gate.problems.filter(p => p !== 'too_many_pages');
          if (problems.length) { block(...problems); break; }
          if (!over) { if (!gate.ok) block('pdf_gate'); break; }
          if (attempt === 3) { block('page_limit'); break; }
          selection = trimForPages(selection, master, 'one_step');
          if (selection.generated) selection = attachModelPieces(selection, selection.generated, master, brief, approvedTranslations);
        }
        record.selectionHash = selection.hash;
        const generated = selection.generated!;
        record.modelLayer.decisions = Object.fromEntries([
          ['summary', generated.summary] as const, ['whyMe', generated.whyMe] as const,
          ...Object.entries(generated.bullets).map(([id, piece]) => [`bullet:${id}`, piece] as const),
        ].map(([key, piece]) => [key, { status: piece?.ok ? 'used' : 'fell_back', violations: piece?.violations ?? [] }]));
        record.coverage.after = jobCoverage(master, selection.sections, brief, { lang: selection.lang, generated: selection.generated,
          approvedTranslations, certificationsBeforeEducation: selection.certificationsBeforeEducation });
        // Retain gate diagnostics (including warnings) even on a blocked render; no file is published yet.
        if (gate && pdf) record.cv = { fileId: '', sha256: sha(pdf), pages: gate.pages, lang: selection.lang, gate };
        if (!isBlocked()) {
          const lang = compositionLanguage(brief), ctx = { answers, masterAnswers: doc!.answers, lang };
          const fields = answerRequestedFields(brief, ctx); record.needsAnswer = fields.needsAnswer;
          const input = { master, selection, brief, years, variantSeed: alloc.applicationId, approvedTranslations };
          const texts: ComposedText[] = [];
          if (alloc.channel === 'email') {
            const email = composeEmail({ ...input, answers, masterAnswers: doc!.answers });
            if ('blocked' in email) {
              if (email.blocked === 'lang_mismatch') { record.status = 'needs_translation'; record.reasons.push('lang_mismatch'); }
              else block(email.blocked);
            } else { record.email = email; texts.push(email.subject, email.body); }
          } else {
            if (typeof post?.applyUrl !== 'string' || !post.applyUrl) block('missing_apply_url');
            else if (master.sections.name && !usableClause(master.clauses.find(c => c.id === master.sections.name)!, lang, approvedTranslations)) {
              record.status = 'needs_translation'; record.reasons.push('lang_mismatch');
            } else { record.kit = { ...composeKit(input), applyUrl: post.applyUrl }; texts.push(record.kit.cover); }
          }
          for (const composed of texts) violations.push(...validateComposed({ composed, master, selection, brief,
            postText: `${post?.title ?? ''}\n${post?.employerName ?? ''}\n${post?.description ?? ''}`, answers: requestedAnswerValues(ctx), years, approvedTranslations }).violations);
          if (violations.length) block('validator');
          const selected = new Set(selectedClauseIds(selection.sections));
          const translationNeeded = selection.lang !== lang || master.clauses.some(c => selected.has(c.id) && !usableClause(c, lang, approvedTranslations));
          if (!isBlocked()) {
            if (translationNeeded) { record.status = 'needs_translation'; record.reasons.push('translation'); }
            else if (alloc.channel === 'email' && fields.needsAnswer.length) record.status = 'needs_answer';
          }
        }
        record.validation = { validatorVersion: 'val-v1', ok: !violations.length && !isBlocked(), violations, atMs: nowMs };
        if (!isBlocked() && record.cv && pdf) {
          const stored = await storeFile({ db, store: deps.blobStore }, { kind: alloc.channel === 'kit' ? 'kit' : 'pdf', subjectKey: subjectId, bytes: pdf, contentType: 'application/pdf' });
          uploaded = stored.fileId ?? null;
          if (stored.error) block(stored.error); else record.cv.fileId = stored.fileId;
        }
      }
    }
  } catch { block('compose_validate_gate_error'); }
  if (record.status === 'blocked' && record.validation) record.validation.ok = false;
  record.contentHash = applicationContentHash(record);
  let published = false;
  try {
    const result = await db.runTransaction(async tx => {
      const final = structuredClone(record);
      const finalBlock = (...reasons: string[]) => { final.status = 'blocked'; final.reasons.push(...reasons); };
      const [latest, a, m, c, p, subject, earlier, file] = await Promise.all([
        tx.get(ref), tx.get(allocRef), tx.get(masterRef), tx.get(convRef), tx.get(postRef),
        subjectRef ? tx.get(subjectRef) : Promise.resolve(null),
        tx.get(db.collection(SANAD_TAILORED_COLLECTION).where('convId', '==', alloc.convId)),
        uploaded ? tx.get(db.collection(SANAD_FILES_COLLECTION).doc(uploaded)) : Promise.resolve(null),
      ]);
      if ((latest.data() as Stored | undefined)?.preparation?.token !== token) throw new Error('Stale preparation fence');
      if (canonical(allocInput(a.data() as Allocation | undefined)) !== canonical(allocInput(alloc)) || canonical(m.data() ?? null) !== canonical(doc ?? null)
        || canonical(conversationInput(c.data() as Conversation | undefined)) !== canonical(conversationInput(conv))
        || canonical(p.data() ?? null) !== canonical(post ?? null) || subject?.data()?.revoked) finalBlock('inputs_changed');
      if (uploaded && (file?.data()?.status !== 'active' || file.data()?.subjectKey !== subjectId || file.data()?.sha256 !== record.cv?.sha256)) finalBlock('file_unavailable');
      if (earlier.docs.filter(d => d.id !== alloc.applicationId && d.data().status === 'ready').length < 3) final.reviewReasons.push('first_three');
      if (master?.reviewRequired) final.reviewReasons.push('master_unverified');
      if (final.status === 'needs_translation') final.reviewReasons.push('translation');
      if (final.status === 'ready' && final.reviewReasons.length) final.status = 'needs_review';
      if (final.status === 'blocked' && final.validation) final.validation.ok = false;
      // An edit invalidates approval (I3); unchanged content keeps it.
      final.approval = final.status !== 'blocked' && priorApproval?.contentHash === final.contentHash ? priorApproval : null;
      tx.set(ref, final);
      // Serializes first-three counting for concurrent applications belonging to the same conversation.
      if (c.exists) tx.update(convRef, { tailoredRevision: FieldValue.increment(1) });
      return final;
    });
    published = result.status !== 'blocked';
    // The superseded PDF is no longer referenced by any record: remove it now, not at the subject purge.
    if (priorFileId && priorFileId !== result.cv?.fileId) {
      try { await purgeFile({ db, store: deps.blobStore }, priorFileId); }
      catch { /* best effort: the subject purge removes it later */ }
    }
    return result;
  } finally {
    // A failed publication or revoked/stale input never leaves an accessible unreferenced upload.
    if (uploaded && !published) await purgeFile({ db, store: deps.blobStore }, uploaded);
  }
}
