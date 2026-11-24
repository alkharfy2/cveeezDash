import type { Firestore } from 'firebase-admin/firestore';
import { SANAD_FILES_COLLECTION, SANAD_FILE_SUBJECTS_COLLECTION, validFileId, validSubjectKey } from '../storage/files';
import type { MasterCv } from './types';
import { validateMaster } from './master';
import type { MasterTranslation } from './translate';

export const SANAD_CV_MASTERS_COLLECTION = 'sanad_cv_masters';
export type MasterAnswers = Partial<Record<'expected_salary' | 'current_salary', { text: string; atMs: number; inboundId: string }>>;
export interface MasterDoc {
  sourceInboundId?: string | null;
  translations?: Partial<Record<'ar' | 'en', MasterTranslation>>;
  answers: MasterAnswers;
  convId: string; subjectId: string; current: MasterCv; status: 'draft' | 'awaiting_approval' | 'approved';
  approval: { version: number; hash: string; atMs: number; inboundId: string } | null;
  pdf: { fileId: string; sha256: string; pages: number; lang: 'ar' | 'en'; masterHash: string } | null;
  /** Last 20 versions; no old customer text is duplicated here. */
  history: { version: number; hash: string; atMs: number; origin: 'extracted' | 'customer_edit' }[];
  createdAtMs: number; updatedAtMs: number;
}
type StoreResult = { ok: true; doc: MasterDoc } | { ok: false;
  error: 'invalid_master' | 'conflict' | 'not_found' | 'stale_hash' | 'missing_pdf' | 'invalid_pdf' | 'subject_mismatch' | 'subject_revoked' };
function ref(db: Firestore, convId: string) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(convId)) throw new Error('Invalid master conversation id');
  return db.collection(SANAD_CV_MASTERS_COLLECTION).doc(convId);
}
export async function readMaster(db: Firestore, convId: string): Promise<MasterDoc | null> {
  const doc = (await ref(db, convId).get()).data() as MasterDoc | undefined;
  return doc ? { ...doc, answers: doc.answers ?? {} } : null;
}
/** expectedVersion 0/null means absent. Both the stored fence and the proposed next version are checked. */
export async function saveMasterVersion(db: Firestore, convId: string, subjectId: string, input: MasterCv,
  opts: { expectedVersion: number | null; nowMs: number; origin: 'extracted' | 'customer_edit'; inboundId?: string }): Promise<StoreResult> {
  const master = structuredClone(input), expected = opts.expectedVersion ?? 0;
  if (!validSubjectKey(subjectId)) return { ok: false, error: 'invalid_master' };
  const target = ref(db, convId);
  return db.runTransaction(async tx => {
    const [snap, subject] = await Promise.all([tx.get(target), tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId))]);
    const old = snap.data() as MasterDoc | undefined;
    if (subject.data()?.revoked) return { ok: false, error: 'subject_revoked' };
    if (old?.subjectId === subjectId && opts.inboundId && old.sourceInboundId === opts.inboundId) return { ok: true, doc: old };
    if (validateMaster(master).length || master.version !== expected + 1) return { ok: false, error: 'invalid_master' };
    if ((old?.current.version ?? 0) !== expected) return { ok: false, error: 'conflict' };
    if (old && old.subjectId !== subjectId) return { ok: false, error: 'subject_mismatch' };
    const doc: MasterDoc = { convId, subjectId, sourceInboundId: opts.inboundId ?? null, current: master, status: 'draft', approval: null, pdf: null, answers: old?.answers ?? {},
      history: [...(old?.history ?? []), { version: master.version, hash: master.hash, atMs: opts.nowMs,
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
    const snap = await tx.get(target), old = snap.data() as MasterDoc | undefined;
    if (!old) return { ok: false, error: 'not_found' };
    if (old.current.hash !== pdf.masterHash) return { ok: false, error: 'stale_hash' };
    const [file, subject] = await Promise.all([tx.get(db.collection(SANAD_FILES_COLLECTION).doc(pdf.fileId)),
      tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(old.subjectId))]);
    if (subject.data()?.revoked) return { ok: false, error: 'subject_revoked' };
    const data = file.data();
    if (data?.status !== 'active' || data.kind !== 'pdf' || data.subjectKey !== old.subjectId || data.sha256 !== pdf.sha256) return { ok: false, error: 'invalid_pdf' };
    if (validateMaster(old.current).length) return { ok: false, error: 'invalid_master' };
    if (old.status === 'approved' && old.pdf?.fileId === pdf.fileId && old.pdf.masterHash === pdf.masterHash) return { ok: true, doc: old };
    const doc: MasterDoc = { ...old, pdf, approval: null, status: 'awaiting_approval', updatedAtMs: nowMs };
    tx.set(target, doc); return { ok: true, doc };
  });
}
export async function approveMaster(db: Firestore, convId: string,
  opts: { hash: string; inboundId: string; nowMs: number }): Promise<StoreResult> {
  const target = ref(db, convId);
  return db.runTransaction(async tx => {
    const old = (await tx.get(target)).data() as MasterDoc | undefined;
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
}
/** Explicit customer answers survive CV corrections; no onboarding salary inference. */
export async function setMasterAnswer(db: Firestore, convId: string, key: keyof MasterAnswers,
  value: NonNullable<MasterAnswers[keyof MasterAnswers]>): Promise<StoreResult> {
  const answer = { ...value };
  if (!['expected_salary', 'current_salary'].includes(key) || !answer.text.trim() || !Number.isFinite(answer.atMs)
    || !answer.inboundId.trim()) throw new Error('Invalid master answer');
  const target = ref(db, convId);
  return db.runTransaction(async tx => {
    const old = (await tx.get(target)).data() as MasterDoc | undefined;
    if (!old) return { ok: false, error: 'not_found' };
    if ((await tx.get(db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(old.subjectId))).data()?.revoked)
      return { ok: false, error: 'subject_revoked' };
    if (old.answers?.[key]?.inboundId === answer.inboundId) return { ok: true, doc: old };
    const doc: MasterDoc = { ...old, answers: { ...old.answers, [key]: answer }, updatedAtMs: answer.atMs };
    tx.set(target, doc); return { ok: true, doc };
  });
}
