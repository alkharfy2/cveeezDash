import type { Firestore } from 'firebase-admin/firestore';
import { purgeFile, SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION, validFileId, validSubjectKey } from '../storage/files';
import type { SanadBlobStore } from '../storage/blob-store';
import type { MasterCv } from './types';
import { validateMaster } from './master';
import type { MasterTranslation } from './translate';

export const SANAD_CV_MASTERS_COLLECTION = 'sanad_cv_masters';
export type MasterAnswers = Partial<Record<'expected_salary' | 'current_salary', { text: string; atMs: number; inboundId: string }>>;
export interface MasterDoc {
  /** Awaiting an interview answer, with no PDF or approval authority yet. */
  interviewDraft?: boolean;
  profileSourceId?: string;
  sourceInboundId?: string | null;
  translations?: Partial<Record<'ar' | 'en', MasterTranslation>>;
  answers: MasterAnswers;
  convId: string; subjectId: string; current: MasterCv; status: 'draft' | 'awaiting_approval' | 'approved';
  approval: { version: number; hash: string; atMs: number; inboundId: string } | null;
  pdf: { fileId: string; sha256: string; pages: number; lang: 'ar' | 'en'; masterHash: string } | null;
  /** Replaced PDFs remain owned until approval and successful cleanup. */
  cleanupFileIds?: string[];
  /** Last 20 versions; no old customer text is duplicated here. */
  history: { version: number; hash: string; atMs: number; origin: 'extracted' | 'customer_edit' | 'customer_approved' | 'sanad_polished'; hadPdf?: true }[];
  createdAtMs: number; updatedAtMs: number;
}
type StoreResult = { ok: true; doc: MasterDoc } | { ok: false;
  error: 'invalid_master' | 'conflict' | 'not_found' | 'stale_hash' | 'missing_pdf' | 'invalid_pdf' | 'subject_mismatch' | 'subject_revoked' };
/** Read-time compatibility only; no migration, version increment or content hash change. */
export function storedMasterDoc(value: unknown): MasterDoc | undefined {
  const doc = value as MasterDoc | undefined;
  if (doc?.current?.sections && doc.current.sections.activities === undefined)
    return { ...doc, current: { ...doc.current, sections: { ...doc.current.sections, activities: [] } } };
  return doc;
}
function ref(db: Firestore, convId: string) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(convId)) throw new Error('Invalid master conversation id');
  return db.collection(SANAD_CV_MASTERS_COLLECTION).doc(convId);
}
export async function readMaster(db: Firestore, convId: string): Promise<MasterDoc | null> {
  const doc = storedMasterDoc((await ref(db, convId).get()).data());
  return doc ? { ...doc, answers: doc.answers ?? {} } : null;
}
/** expectedVersion 0/null means absent. Both the stored fence and the proposed next version are checked. */
export async function saveMasterVersion(db: Firestore, convId: string, subjectId: string, input: MasterCv,
  opts: { expectedVersion: number | null; nowMs: number; origin: 'extracted' | 'customer_edit' | 'customer_approved' | 'sanad_polished'; inboundId?: string; profileSourceId?: string; interviewDraft?: boolean }): Promise<StoreResult> {
  const master = structuredClone(input), expected = opts.expectedVersion ?? 0;
  if (!validSubjectKey(subjectId)) return { ok: false, error: 'invalid_master' };
  const target = ref(db, convId);
  return db.runTransaction(async tx => {
    const [snap, subject] = await Promise.all([tx.get(target), tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId))]);
    const stored = storedMasterDoc(snap.data());
    const conversation = stored && stored.subjectId !== subjectId
      ? (await tx.get(db.collection('sanad_conversations').doc(convId))).data() : undefined;
    const retired = stored && conversation?.subjectId === subjectId && conversation.revokedSubjects?.includes(stored.subjectId);
    const old = retired ? undefined : stored;
    if (old && old.subjectId !== subjectId) return { ok: false, error: 'subject_mismatch' };
    if (subject.data()?.revoked) return { ok: false, error: 'subject_revoked' };
    if (old?.subjectId === subjectId && opts.inboundId && old.sourceInboundId === opts.inboundId) return { ok: true, doc: old };
    if (validateMaster(master).length || master.version !== expected + 1) return { ok: false, error: 'invalid_master' };
    if ((old?.current.version ?? 0) !== expected) return { ok: false, error: 'conflict' };
    const profileSourceId = opts.origin === 'extracted' ? opts.profileSourceId : old?.profileSourceId;
    // A polish can land between saving an interview answer and committing the inbound turn.
    const sourceInboundId = opts.inboundId ?? (opts.origin === 'sanad_polished' ? old?.sourceInboundId ?? null : null);
    // Fixture and pre-history docs carry no history array (CI sanad-emu-review).
    const history = (old?.history ?? []).map(h => old!.pdf && h.version === old!.current.version ? { ...h, hadPdf: true as const } : h);
    const doc: MasterDoc = { convId, subjectId, ...(profileSourceId ? { profileSourceId } : {}), sourceInboundId, current: master,
      status: opts.interviewDraft ? 'awaiting_approval' : 'draft', ...(opts.interviewDraft ? { interviewDraft: true } : {}), approval: null, pdf: null, answers: old?.answers ?? {},
      cleanupFileIds: [...new Set([...(old?.cleanupFileIds ?? []), ...(old?.pdf ? [old.pdf.fileId] : [])])],
      history: [...history, { version: master.version, hash: master.hash, atMs: opts.nowMs,
        origin: opts.origin }].slice(-20),
      createdAtMs: old?.createdAtMs ?? opts.nowMs, updatedAtMs: opts.nowMs };
    tx.set(target, doc); return { ok: true, doc };
  });
}
/** A PDF is private, active, subject-owned, and attached only to the exact content hash rendered. */
export async function attachMasterPdf(db: Firestore, convId: string,
  input: NonNullable<MasterDoc['pdf']> & { nowMs?: number }): Promise<StoreResult> {
  const { nowMs = Date.now(), ...pdf } = input;
  if (!validFileId(pdf.fileId) || !/^[a-f0-9]{64}$/.test(pdf.sha256) || !Number.isInteger(pdf.pages) || pdf.pages < 1
    || !['ar', 'en'].includes(pdf.lang)) return { ok: false, error: 'invalid_pdf' };
  const target = ref(db, convId);
  return db.runTransaction(async tx => {
    const snap = await tx.get(target), old = storedMasterDoc(snap.data());
    if (!old) return { ok: false, error: 'not_found' };
    if (old.current.hash !== pdf.masterHash) return { ok: false, error: 'stale_hash' };
    const [file, subject] = await Promise.all([tx.get(db.collection(SANAD_FILES_COLLECTION).doc(pdf.fileId)),
      tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(old.subjectId))]);
    if (subject.data()?.revoked) return { ok: false, error: 'subject_revoked' };
    const data = file.data();
    if (data?.status !== 'active' || data.kind !== 'pdf' || data.subjectKey !== old.subjectId || data.sha256 !== pdf.sha256) return { ok: false, error: 'invalid_pdf' };
    if (validateMaster(old.current).length) return { ok: false, error: 'invalid_master' };
    if (old.status === 'approved' && old.pdf?.fileId === pdf.fileId && old.pdf.masterHash === pdf.masterHash) return { ok: true, doc: old };
    // Interview questions share the existing reminder scanner, but must not consume
    // any of the three reminders for the actual PDF review. Consume this marker once.
    const reminderRef = old.interviewDraft ? db.collection('sanad_master_reminder_versions').doc(`${convId}_${old.current.hash}`) : null;
    const reminder = reminderRef ? await tx.get(reminderRef) : null;
    const { interviewDraft: _interviewDraft, ...renderedOld } = old;
    const doc: MasterDoc = { ...renderedOld, pdf, approval: null, status: 'awaiting_approval', updatedAtMs: nowMs };
    if (reminderRef && typeof reminder?.data()?.count === 'number' && reminder.data()!.count > 0)
      tx.update(reminderRef, { count: reminder.data()!.count - 1 });
    doc.cleanupFileIds = [...new Set([...(old.cleanupFileIds ?? []), ...(old.pdf ? [old.pdf.fileId] : [])])]
      .filter(id => id !== pdf.fileId);
    tx.set(target, doc); return { ok: true, doc };
  });
}
export async function approveMaster(db: Firestore, convId: string,
  opts: { hash: string; inboundId: string; nowMs: number }, store?: SanadBlobStore): Promise<StoreResult> {
  const target = ref(db, convId);
  const result: StoreResult = await db.runTransaction(async tx => {
    const old = storedMasterDoc((await tx.get(target)).data());
    if (!old) return { ok: false, error: 'not_found' };
    if (old.current.hash !== opts.hash) return { ok: false, error: 'stale_hash' };
    if (old.pdf?.masterHash !== opts.hash) return { ok: false, error: 'missing_pdf' };
    if ((await tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(old.subjectId))).data()?.revoked) return { ok: false, error: 'subject_revoked' };
    if (validateMaster(old.current).length) return { ok: false, error: 'invalid_master' };
    if (old.approval?.hash === opts.hash && old.approval.version === old.current.version) return { ok: true, doc: old };
    const doc: MasterDoc = { ...old, status: 'approved', updatedAtMs: opts.nowMs,
      approval: { version: old.current.version, hash: opts.hash, inboundId: opts.inboundId, atMs: opts.nowMs } };
    tx.set(target, doc); return { ok: true, doc };
  });
  if (result.ok) {
    try { await cleanupMasterPdfs(db, convId, store); }
    catch { /* Approval succeeded; durable cleanup ownership remains for a retry. */ }
  }
  return result;
}
/** Claim retirement with the master/subject/application fences before deleting any blob. */
async function cleanupMasterPdfs(db: Firestore, convId: string, store?: SanadBlobStore): Promise<void> {
  const target = ref(db, convId), master = await readMaster(db, convId);
  for (const fileId of master?.cleanupFileIds ?? []) {
    try {
      if (!validFileId(fileId)) continue;
      const fileRef = db.collection(SANAD_FILES_COLLECTION).doc(fileId);
      const claimed = await db.runTransaction(async tx => {
        const current = storedMasterDoc((await tx.get(target)).data());
        if (!current || current.status !== 'approved' || current.approval?.hash !== current.current.hash
          || current.approval.version !== current.current.version
          || current.pdf?.masterHash !== current.current.hash || current.pdf.fileId === fileId
          || !current.cleanupFileIds?.includes(fileId)) return false;
        const [subject, file, applications] = await Promise.all([
          tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(current.subjectId)), tx.get(fileRef),
          tx.get(db.collection('sanad_tailored').where('cv.fileId', '==', fileId).limit(1)),
        ]);
        // Subject-wide erasure owns cleanup once its barrier is raised.
        if (subject.data()?.revoked || !applications.empty) return false;
        const data = file.data();
        if (data && (data.subjectKey !== current.subjectId || data.kind !== 'pdf')) return false;
        // Atomic with the reference checks: attachment/publication requires an active file.
        if (data && ['active', 'pending'].includes(data.status))
          tx.update(fileRef, { status: 'revoked', revokedAt: new Date(), revokeReason: 'replaced_master_pdf' });
        return true;
      });
      if (!claimed) continue;
      store ??= (await import('../storage/r2-private')).privateR2Store();
      await purgeFile({ db, store }, fileId);
      await db.runTransaction(async tx => {
        const current = storedMasterDoc((await tx.get(target)).data());
        if (current && current.subjectId === master?.subjectId && current.cleanupFileIds?.includes(fileId))
          tx.update(target, { cleanupFileIds: current.cleanupFileIds.filter(id => id !== fileId) });
      });
    } catch { /* Keep durable ownership; an idempotent approval retries failed cleanup. */ }
  }
}
/** Explicit customer answers survive CV corrections; no onboarding salary inference. */
export async function setMasterAnswer(db: Firestore, convId: string, key: keyof MasterAnswers,
  value: NonNullable<MasterAnswers[keyof MasterAnswers]>): Promise<StoreResult> {
  const answer = { ...value };
  if (!['expected_salary', 'current_salary'].includes(key) || !answer.text.trim() || !Number.isFinite(answer.atMs)
    || !answer.inboundId.trim()) throw new Error('Invalid master answer');
  const target = ref(db, convId);
  return db.runTransaction(async tx => {
    const old = storedMasterDoc((await tx.get(target)).data());
    if (!old) return { ok: false, error: 'not_found' };
    if ((await tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(old.subjectId))).data()?.revoked)
      return { ok: false, error: 'subject_revoked' };
    if (old.answers?.[key]?.inboundId === answer.inboundId) return { ok: true, doc: old };
    const doc: MasterDoc = { ...old, answers: { ...old.answers, [key]: answer }, updatedAtMs: answer.atMs };
    tx.set(target, doc); return { ok: true, doc };
  });
}
