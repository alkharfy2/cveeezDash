import type { Firestore, Query } from 'firebase-admin/firestore';
import { SANAD_TAILORED_COLLECTION, type TailoredRecord } from './application';
import { SANAD_CV_MASTERS_COLLECTION, storedMasterDoc, type MasterDoc } from './store';
import { checkTranslatedClause } from './translate';
import { clauseNeedsTranslation } from './clause-language';
import { validateMaster } from './master';
import { allocationCustomerLabel } from '../alloc/presentation';
import { SANAD_CONVERSATIONS_COLLECTION, type Conversation } from '../funnel/store';
import { SANAD_FILE_SUBJECTS_COLLECTION } from '../storage/files';
import { fileLinkUrl, mintFileToken } from '../storage/links';

export const TAILORED_STATUSES = ['ready', 'blocked', 'needs_answer', 'needs_translation', 'needs_review', 'stale'] as const;
export async function reviewCustomerLabels(db: Firestore, convIds: string[]) {
  const ids = [...new Set(convIds)];
  const docs = ids.length ? await db.getAll(...ids.map(id => db.collection(SANAD_CONVERSATIONS_COLLECTION).doc(id))) : [];
  return new Map(docs.map(d => [d.id, allocationCustomerLabel(d.data() as Partial<Conversation> | undefined)]));
}
async function revokedSubjects(db: Firestore, ids: string[]) {
  const keys = [...new Set(ids.filter(Boolean))];
  const docs = keys.length ? await db.getAll(...keys.map(id => db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(id))) : [];
  return new Set(docs.filter(d => d.data()?.revoked === true).map(d => d.id));
}
export function violationCodes(violations: unknown[]): string[] {
  return [...new Set(violations.flatMap(v => typeof v === 'string' ? [v]
    : v && typeof v === 'object' && 'code' in v && typeof v.code === 'string' ? [v.code] : ['validator_error']))];
}
export async function tailoredRecords(db: Firestore, status: string | null, limit: number) {
  let query: Query = db.collection(SANAD_TAILORED_COLLECTION);
  if (status) query = query.where('status', '==', status);
  const snapshot = await query.orderBy('createdAtMs', 'desc').limit(limit).get();
  const records = snapshot.docs.map(d => ({ ...d.data() as TailoredRecord, applicationId: d.id }));
  const [labels, revoked] = await Promise.all([reviewCustomerLabels(db, records.map(r => r.convId)), revokedSubjects(db, records.map(r => r.subjectId))]);
  return { items: records.filter(r => !revoked.has(r.subjectId)).map(r => ({ id: r.applicationId, status: r.status, channel: r.channel,
    reasons: r.reasons, reviewReasons: r.reviewReasons, needsAnswer: r.needsAnswer, coverage: r.coverage,
    validation: r.validation ? { ok: r.validation.ok, codes: violationCodes(r.validation.violations) } : null,
    createdAtMs: r.createdAtMs, customer: labels.get(r.convId) })), hasMore: snapshot.size === limit };
}
export async function tailoredRecord(db: Firestore, id: string) {
  const record = (await db.collection(SANAD_TAILORED_COLLECTION).doc(id).get()).data() as TailoredRecord | undefined;
  if (!record || (await revokedSubjects(db, [record.subjectId])).has(record.subjectId)) return null;
  const labels = await reviewCustomerLabels(db, [record.convId]);
  return { id, status: record.status, channel: record.channel, customer: labels.get(record.convId), reasons: record.reasons,
    reviewReasons: record.reviewReasons, needsAnswer: record.needsAnswer, coverage: record.coverage,
    validation: record.validation, email: record.email, kit: record.kit, model: record.modelLayer,
    pageCount: record.cv?.pages ?? null, gate: record.cv?.gate ?? null, createdAtMs: record.createdAtMs,
    pdfUrl: record.cv?.fileId ? fileLinkUrl(mintFileToken(record.cv.fileId, { audience: 'staff', ttlSeconds: 300 })) : null };
}
function translationRows(doc: MasterDoc, lang: 'ar' | 'en') {
  const translation = doc.translations?.[lang];
  if (!translation) return [];
  const needed = doc.current.clauses.filter(c => clauseNeedsTranslation(c, lang)).map(c => c.id);
  const mismatch = JSON.stringify([...needed].sort()) !== JSON.stringify(Object.keys(translation.clauses).sort());
  const ids = [...new Set([...needed, ...Object.keys(translation.clauses)])];
  return ids.map(id => {
    const clause = translation.clauses[id];
    const source = doc.current.clauses.find(c => c.id === id);
    return { id, source: source?.text ?? '', kind: source?.kind ?? 'unknown', text: clause?.text ?? '',
      checks: [...new Set([...(clause?.checks ?? ['empty_translation']), ...(source ? checkTranslatedClause(source, clause?.text ?? '', lang) : ['unknown_clause']),
        ...(translation.masterHash !== doc.current.hash ? ['stale_hash'] : []), ...(validateMaster(doc.current).length ? ['invalid_master'] : []),
        ...(mismatch ? ['translation_clause_mismatch'] : [])])] };
  });
}
export async function pendingTranslations(db: Firestore) {
  // Two indexed, bounded queries, rather than scanning customer masters.
  const snapshots = await Promise.all((['ar', 'en'] as const).map(lang => db.collection(SANAD_CV_MASTERS_COLLECTION)
    .where(`translations.${lang}.status`, '==', 'pending_review').orderBy('updatedAtMs', 'desc').limit(50).get()));
  const docs = snapshots.flatMap((snap, index) => snap.docs.map(d => ({ convId: d.id, doc: storedMasterDoc(d.data())!, lang: index === 0 ? 'ar' as const : 'en' as const })));
  const [labels, revoked] = await Promise.all([reviewCustomerLabels(db, docs.map(d => d.convId)), revokedSubjects(db, docs.map(d => d.doc.subjectId))]);
  return { items: docs.filter(d => !revoked.has(d.doc.subjectId)).map(({ convId, doc, lang }) => {
    const clauses = translationRows(doc, lang);
    return { convId, lang, customer: labels.get(convId), clauseCount: clauses.length,
      failedChecks: [...new Set(clauses.flatMap(c => c.checks))] };
  }), hasMore: snapshots.some(s => s.size === 50) };
}
export async function translationDetail(db: Firestore, convId: string, lang: 'ar' | 'en') {
  const doc = storedMasterDoc((await db.collection(SANAD_CV_MASTERS_COLLECTION).doc(convId).get()).data());
  const t = doc?.translations?.[lang];
  if (!doc || !t || (await revokedSubjects(db, [doc.subjectId])).has(doc.subjectId)) return null;
  return { convId, lang, masterHash: t.masterHash, status: t.status, clauses: translationRows(doc, lang) };
}
/** Read-only validation for inline edits; approval rechecks the same rules transactionally. */
export async function checkTranslationEdits(db: Firestore, input: {
  convId: string; lang: 'ar' | 'en'; masterHash: string; edits: Record<string, string>;
}) {
  const doc = storedMasterDoc((await db.collection(SANAD_CV_MASTERS_COLLECTION).doc(input.convId).get()).data());
  if (!doc || validateMaster(doc.current).length || doc.current.hash !== input.masterHash || doc.translations?.[input.lang]?.masterHash !== input.masterHash
    || (await revokedSubjects(db, [doc.subjectId])).has(doc.subjectId)) return null;
  const rows = translationRows(doc, input.lang);
  if (Object.keys(input.edits).some(id => !rows.some(c => c.id === id))) return null;
  return { convId: input.convId, lang: input.lang, masterHash: input.masterHash, status: doc.translations[input.lang]!.status,
    clauses: rows.map(row => { const text = input.edits[row.id] ?? row.text, source = doc.current.clauses.find(c => c.id === row.id);
      return { ...row, text, checks: [...new Set([...(source ? checkTranslatedClause(source, text, input.lang) : ['unknown_clause']),
        ...row.checks.filter(c => c === 'translation_clause_mismatch')])] }; }) };
}
export type TailoredRecordsResponse = Awaited<ReturnType<typeof tailoredRecords>>;
export type TailoredRecordDetail = NonNullable<Awaited<ReturnType<typeof tailoredRecord>>>;
export type PendingTranslationsResponse = Awaited<ReturnType<typeof pendingTranslations>>;
export type TranslationDetail = NonNullable<Awaited<ReturnType<typeof translationDetail>>>;
