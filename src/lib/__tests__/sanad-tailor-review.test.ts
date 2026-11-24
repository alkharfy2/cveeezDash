import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { fixtureMaster } from '../sanad/cv/fixture-master';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { clauseNeedsTranslation } from '../sanad/cv/clause-language';
import { tailoredRecords, tailoredRecord, pendingTranslations, translationDetail, checkTranslationEdits } from '../sanad/cv/tailor-review';
import { verifyFileToken } from '../sanad/storage/links';

async function main() {
  const master = fixtureMaster(MASTER_CV_FIXTURES[0]);
  const source = master.clauses.filter(c => clauseNeedsTranslation(c, 'ar'));
  const clauses = Object.fromEntries(source.map(c => [c.id, { text: `ترجمة تجريبية ${c.text}`, checks: [] }]));
  const data = new Map<string, Record<string, unknown>>([
    ['sanad_cv_masters/c1', { subjectId: 'subject1', current: master, updatedAtMs: 10, translations: { ar: {
      masterHash: master.hash, clauses, status: 'pending_review' } } }],
    ['sanad_conversations/c1', { sim: { label: 'مراجعة 01012345678' } }],
    ['sanad_conversations/c2', { gateway: { conversationId: '201001234567', session: 'session' } }],
    ['sanad_file_subjects/subject1', { revoked: false }],
    ['sanad_file_subjects/erased', { revoked: true }],
    ['sanad_tailored/a1', { convId: 'c1', subjectId: 'subject1', createdAtMs: 10, status: 'needs_review', channel: 'email',
      reasons: ['validator'], reviewReasons: ['first_three'], needsAnswer: [], coverage: { before: {}, after: {} },
      validation: { ok: false, violations: [{ code: 'uncovered_claim', token: 'PRIVATE DETAIL' }] },
      cv: { fileId: 'private_pdf', pages: 1 }, email: { body: { text: 'PRIVATE BODY' } } }],
    ['sanad_tailored/a2', { convId: 'c2', subjectId: 'erased', createdAtMs: 20, status: 'needs_review', reasons: [], reviewReasons: [], needsAnswer: [] }],
  ]);
  const queries: { name: string; limit: number; field: string }[] = [];
  const valueAt = (v: unknown, path: string): unknown => path.split('.').reduce((v, key) => v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined, v);
  const snapshot = (path: string) => ({ id: path.split('/').at(-1)!, data: () => structuredClone(data.get(path)) });
  const ref = (path: string) => ({ path, get: async () => snapshot(path) });
  const query = (name: string, filters: [string, unknown][] = [], order = '', cap = Infinity) => ({
    doc: (id: string) => ref(`${name}/${id}`),
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]], order, cap),
    orderBy: (field: string) => query(name, filters, field, cap), limit: (limit: number) => query(name, filters, order, limit),
    get: async () => {
      assert(Number.isFinite(cap), 'all list queries are bounded'); queries.push({ name, limit: cap, field: order });
      const docs = [...data.entries()].filter(([path, value]) => path.startsWith(`${name}/`) && filters.every(([field, expected]) => valueAt(value, field) === expected))
        .sort((a, b) => Number(valueAt(b[1], order)) - Number(valueAt(a[1], order))).slice(0, cap).map(([path]) => snapshot(path));
      return { docs, size: docs.length };
    },
  });
  const db = { collection: (name: string) => query(name), getAll: async (...refs: { path: string }[]) => refs.map(r => snapshot(r.path)) } as unknown as Firestore;
  const rows = await tailoredRecords(db, 'needs_review', 30);
  assert.equal(rows.items.length, 1, 'erasure barrier removes revoked-subject records');
  assert.deepEqual(rows.items[0].validation, { ok: false, codes: ['uncovered_claim'] });
  assert(!JSON.stringify(rows).includes('PRIVATE'), 'list projects codes, not private text');
  assert(!JSON.stringify(rows).includes('01012345678'), 'existing customer label helper redacts phones');
  const pending = await pendingTranslations(db);
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].clauseCount, source.length);
  assert(queries.some(q => q.name === 'sanad_cv_masters' && q.limit === 50));
  const detail = await translationDetail(db, 'c1', 'ar'); assert(detail);
  const changedId = source[0].id;
  const preview = await checkTranslationEdits(db, { convId: 'c1', lang: 'ar', masterHash: master.hash, edits: { [changedId]: 'ترجمة 99999' } });
  assert(preview?.clauses.find(c => c.id === changedId)?.checks.includes('digits_changed'));
  assert.equal((await translationDetail(db, 'c1', 'ar'))?.clauses.find(c => c.id === changedId)?.text, clauses[changedId].text, 'checking edits never persists them');
  assert.equal(await checkTranslationEdits(db, { convId: 'c1', lang: 'ar', masterHash: '0'.repeat(64), edits: {} }), null);
  process.env.SANAD_FILE_LINK_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.SANAD_FILE_LINK_KEY_ID = 'test';
  const record = await tailoredRecord(db, 'a1'); assert(record?.pdfUrl);
  const token = record.pdfUrl.split('/').at(-1)!;
  assert.equal(verifyFileToken(token)?.fileId, 'private_pdf');
  assert.equal(verifyFileToken(token, process.env, Date.now() + 301_000), null, 'five minute expiry');
  assert.equal(await tailoredRecord(db, 'a2'), null);
  assert.equal(await translationDetail(db, 'missing', 'ar'), null);
  console.log('✓ bounded review queries, private list projections, label redaction, erasure barriers, read-only translation edits and expiring PDF links');
}
main().catch(() => { console.error('Sanad tailor review test failed'); process.exitCode = 1; });
