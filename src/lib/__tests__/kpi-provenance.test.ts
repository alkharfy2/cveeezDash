import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { provenanceLabel, manualProvenance } from '../kpi/provenance';
import { manualSchema, manualNumbers, readManual } from '../kpi/manual';
import { scorecard, type ScorecardInput } from '../kpi/scorecard';
import { assessmentSchema, assessmentMetric, latestAssessment, type Assessment, type AssessmentInput } from '../kpi/assessments';
import { saveManual } from '../kpi/server/manual-writes';
import { createAssessment, readLatestAssessments, ASSESSMENT_READ_CAP } from '../kpi/server/assessment-store';
import { assessmentHandlers } from '../kpi/server/assessment-api';
import { recordCourseResult } from '../kpi/server/course-assessment';

type Row = Record<string, any>;
type Ref = { collection: string; id: string };
const cycle = '2026-10';
const at = new Date('2026-10-12T12:00:00Z');
const snapshot = (ref: Ref, row?: Row) => ({ id: ref.id, ref, exists: row !== undefined, data: () => row });
class Query {
  constructor(readonly store: Store, readonly collection: string, readonly filters: [string, unknown][] = [], readonly sort?: string, readonly direction = 'asc', readonly cap?: number) {}
  where(field: string, op: string, value: unknown) {
    assert.equal(op, '==');
    return new Query(this.store, this.collection, [...this.filters, [field, value]], this.sort, this.direction, this.cap);
  }
  orderBy(field: string, direction: string) { return new Query(this.store, this.collection, this.filters, field, direction, this.cap); }
  limit(cap: number) { return new Query(this.store, this.collection, this.filters, this.sort, this.direction, cap); }
  doc(id = 'auto-' + ++this.store.serial): Ref { return { collection: this.collection, id }; }
  async get() {
    assert.ok(this.cap && this.cap <= ASSESSMENT_READ_CAP + 1, 'Every assessment query has a read cap');
    this.store.queries.push(this);
    let entries = [...(this.store.rows.get(this.collection) ?? [])].filter(([, row]) => this.filters.every(([field, value]) => row[field] === value));
    if (this.sort) entries.sort(([, a], [, b]) => {
      const av = a[this.sort!], bv = b[this.sort!];
      return (av < bv ? -1 : av > bv ? 1 : 0) * (this.direction === 'desc' ? -1 : 1);
    });
    entries = entries.slice(0, this.cap);
    return { docs: entries.map(([id, row]) => snapshot({ collection: this.collection, id }, row)) };
  }
}
class Store {
  serial = 0;
  rows = new Map<string, Map<string, Row>>();
  queries: Query[] = [];
  transactions: { ref: Ref; data: Row; merge: boolean; create: boolean }[][] = [];
  collection(name: string) { return new Query(this, name); }
  put(collection: string, id: string, data: Row) {
    if (!this.rows.has(collection)) this.rows.set(collection, new Map());
    this.rows.get(collection)!.set(id, data);
  }
  get(collection: string, id: string) { return this.rows.get(collection)?.get(id); }
  all(collection: string) { return [...(this.rows.get(collection)?.values() ?? [])]; }
  async runTransaction<T>(callback: (tx: Transaction) => Promise<T>): Promise<T> {
    const pending: Store['transactions'][number] = [];
    const tx = {
      get: async (ref: Ref | Query) => {
        assert.equal(pending.length, 0, 'All reads precede writes');
        return ref instanceof Query ? ref.get() : snapshot(ref, this.get(ref.collection, ref.id));
      },
      set: (ref: Ref, data: Row, options?: { merge: boolean }) => { pending.push({ ref, data, merge: options?.merge ?? false, create: false }); },
      create: (ref: Ref, data: Row) => { assert.equal(this.get(ref.collection, ref.id), undefined, 'Append-only rows cannot be overwritten'); pending.push({ ref, data, merge: false, create: true }); },
    } as unknown as Transaction;
    const result = await callback(tx);
    for (const write of pending) {
      const old = this.get(write.ref.collection, write.ref.id) ?? {};
      this.put(write.ref.collection, write.ref.id, write.merge ? { ...old, ...write.data, ...(write.data.provenance ? { provenance: { ...old.provenance, ...write.data.provenance } } : {}) } : write.data);
    }
    this.transactions.push(pending);
    return result;
  }
  get db() { return this as unknown as Firestore; }
}
const baseInput: ScorecardInput = { workingDays: 26, approvedLeaveDays: 0, absenceDays: 0, pmTargetPerDay: 2, collected: 100, pmCopies: 0, prAgreements: 0, prContacts: 0, crossSell: 0, firstReplyMeanSec: null, activeMinutes: 0, customers: 0, boughtCustomers: 0 };
const input: AssessmentInput = { uid: 'own', type: 'english', cycleKey: cycle, contentVersion: 'oral-v1', score: 70, source: 'manual' };
async function main() {
  assert.deepEqual(['measured', 'manual', 'default', 'na'].map(source => provenanceLabel(source as Parameters<typeof provenanceLabel>[0])), ['', 'يدوي', 'افتراضي', 'لا ينطبق']);
  const card = scorecard({ ...baseInput, quality: .7, provenance: { 9: { source: 'manual', enteredBy: 'owner', enteredAt: at.toISOString() }, 2: { source: 'default' } } });
  assert.equal(card.rows[0].source, 'measured');
  assert.equal(card.rows[1].source, 'default');
  assert.equal(card.rows[5].source, 'na');
  assert.equal(card.rows[8].source, 'manual');
  assert.equal(card.rows[8].enteredBy, 'owner');
  assert.equal(card.rows[8].enteredAt, at.toISOString());
  assert.equal(card.score, scorecard({ ...baseInput, quality: .7 }).score, 'Provenance cannot change scoring');
  const store = new Store();
  store.put('users', 'own', { role: 'moderator' });
  store.put('users', 'other', { role: 'moderator' });
  store.put('kpi_manual', cycle + '__own', { quality: .7, english: 50, typing: 30, updatedBy: 'old-owner', updatedAt: at, provenance: { quality: { enteredBy: 'old-owner', enteredAt: at } } });
  await saveManual(store.db, { cycle, uid: 'own' }, { english: 80 }, 'owner', at, 'إعادة التقييم');
  let current = store.get('kpi_manual', cycle + '__own')!;
  assert.equal(current.quality, .7);
  assert.equal(current.typing, 30);
  assert.equal(current.english, 80);
  assert.equal(current.provenance.quality.enteredBy, 'old-owner');
  assert.equal(current.provenance.typing.enteredBy, 'old-owner', 'A partial save preserves document-level legacy attribution');
  assert.equal(current.provenance.english.enteredBy, 'owner');
  assert.deepEqual(store.all('kpi_manual_versions')[0], { cycle, uid: 'own', changes: { english: { before: 50, after: 80 } }, reason: 'إعادة التقييم', by: 'owner', at });
  assert.deepEqual(store.transactions[0].map(write => write.ref.collection), ['kpi_manual', 'kpi_manual_versions', 'audit_log']);
  assert.equal(store.transactions[0][0].merge, true);
  await saveManual(store.db, { cycle, uid: 'own' }, { english: null }, 'owner', at);
  current = store.get('kpi_manual', cycle + '__own')!;
  assert.equal(current.english, null);
  assert.equal(current.quality, .7);
  assert.deepEqual(store.all('kpi_manual_versions')[1].changes, { english: { before: 80, after: null } });
  await saveManual(store.db, { cycle, uid: 'own' }, {}, 'another-owner', at);
  assert.equal('provenance' in store.transactions[2][0].data, false, 'An empty save must not replace the provenance map');
  assert.equal(store.get('kpi_manual', cycle + '__own')?.provenance.quality.enteredBy, 'old-owner');
  assert.equal(manualNumbers(readManual(current)).english, undefined);
  assert.equal(manualProvenance({ updatedBy: 'legacy', updatedAt: at }, 'typing').enteredBy, 'legacy');
  assert.throws(() => manualSchema.parse({ quality: 2 }));

  await createAssessment(store.db, input, 'owner', at);
  await createAssessment(store.db, { ...input, score: 85 }, 'owner', at);
  await createAssessment(store.db, { ...input, cycleKey: '2026-11' }, 'owner', at);
  await createAssessment(store.db, { ...input, uid: 'other' }, 'owner', at);
  await createAssessment(store.db, { ...input, type: 'typing', score: 42, accuracy: .96, source: 'test' }, 'owner', at);
  await createAssessment(store.db, { ...input, type: 'platforms', score: 90 }, 'owner', at);
  const attempts = store.all('staff_assessments') as Assessment[];
  assert.deepEqual(attempts.slice(0, 4).map(a => a.attempt), [1, 2, 1, 1]);
  assert.equal(latestAssessment(attempts, 'own', 'english', cycle)?.score, 85);
  assert.equal(latestAssessment(attempts, 'own', 'english', '2026-11')?.score, 70);
  const latest = await readLatestAssessments(store.db, cycle, 'own');
  assert.equal(latest.length, 3);
  assert.equal(store.queries.slice(-3).every(query => query.cap === 1), true);
  const english = assessmentMetric(attempts, 'own', 'english', cycle, { english: 20 }, {});
  assert.equal(english.value, 85);
  assert.deepEqual(english.provenance, { source: 'manual', enteredBy: 'owner', enteredAt: at.toISOString() });
  assert.equal(assessmentMetric(attempts, 'own', 'typing', cycle, {}, {}).provenance.source, 'measured');
  assert.equal(assessmentMetric(attempts, 'own', 'platforms', cycle, {}, {}).value, .9);
  assert.equal(assessmentMetric([], 'own', 'english', cycle, { english: 60 }, { updatedBy: 'legacy', updatedAt: at }).value, 60);
  assert.equal(assessmentMetric([], 'own', 'platforms', cycle, { platformTests: .8 }, {}).value, .8);
  assert.equal(assessmentMetric([], 'own', 'typing', cycle, {}, {}).provenance.source, 'na');
  assert.throws(() => assessmentSchema.parse({ ...input, score: 101 }));
  assert.throws(() => assessmentSchema.parse({ ...input, accuracy: .8 }));
  assert.throws(() => assessmentSchema.parse({ ...input, details: { note: 'x'.repeat(8193) } }));
  assert.throws(() => assessmentSchema.parse({ ...input, type: 'typing', accuracy: 1.01 }));
  assert.throws(() => assessmentSchema.parse({ ...input, gradedBy: 'forged' }));
  assert.throws(() => assessmentSchema.parse({ ...input, cycleKey: '2026-09' }));

  let actor = { uid: 'own', role: 'moderator' };
  let invalidated = 0;
  const api = assessmentHandlers({ viewer: async () => actor, admin: async () => actor, db: () => store.db, invalidate: () => { invalidated++; }, error: error => Response.json({ error: String(error) }, { status: 400 }) });
  const request = new Request('http://localhost/api/kpi/assessments?cycle=' + cycle + '&uid=other');
  const own = await (await api.GET(request)).json();
  assert.ok(own.attempts.length > 0);
  assert.ok(own.attempts.every((a: Assessment) => a.uid === 'own'), 'Employee GET ignores a forged target UID');
  assert.ok(store.queries.at(-1)?.filters.some(([field, value]) => field === 'uid' && value === 'own'));
  const post = (body: unknown) => new Request('http://localhost/api/kpi/assessments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const before = store.all('staff_assessments').length;
  assert.equal((await api.POST(post(input))).status, 403);
  assert.equal(store.all('staff_assessments').length, before);
  actor = { uid: 'owner-token', role: 'admin' };
  const saved = await (await api.POST(post(input))).json();
  assert.equal(saved.attempt, 3);
  assert.equal(store.all('staff_assessments').at(-1)?.gradedBy, 'owner-token');
  assert.equal(invalidated, 1);
  assert.equal((await api.POST(post({ ...input, gradedBy: 'forged' }))).status, 400);
  actor = { uid: 'manager', role: 'moderator_manager' };
  const other = await (await api.GET(request)).json();
  assert.ok(other.attempts.every((a: Assessment) => a.uid === 'other'));
  const team = await (await api.GET(new Request('http://localhost/api/kpi/assessments?cycle=' + cycle))).json();
  assert.ok(team.attempts.some((a: Assessment) => a.uid === 'other'));
  assert.ok(team.attempts.some((a: Assessment) => a.uid === 'own'));

  for (const [courseId, passed, score] of [['course1', true, 80], ['course1', false, 30], ['course2', true, undefined]] as const) {
    await store.runTransaction(tx => recordCourseResult(tx, store.db, { uid: 'own', courseId, passed, score }, 'course-v1', 'owner', at));
  }
  const courses = store.all('staff_assessments').filter(a => a.type === 'course') as Assessment[];
  assert.deepEqual(courses.map(a => [a.courseId, a.attempt, a.score]), [['course1', 1, 80], ['course1', 2, 30], ['course2', 1, 100]]);
  assert.equal(store.get('course_results', 'course1__own')?.score, 30);
  assert.equal(store.get('course_results', 'course1__own')?.passed, false);
  assert.equal('score' in store.get('course_results', 'course2__own')!, false, 'Existing no-score course document behavior is preserved');
  assert.equal(courses[2].details?.scoreProvided, false);
  assert.deepEqual(store.transactions.at(-1)?.map(write => write.ref.collection), ['course_results', 'staff_assessment_heads', 'staff_assessments', 'audit_log']);
  const heads = store.all('staff_assessment_heads');
  assert.ok(heads.some(head => head.attempt === 3), 'Stream heads serialize attempt numbering');
  const overflow = new Store();
  for (let n = 0; n <= ASSESSMENT_READ_CAP; n++) overflow.put('staff_assessments', String(n), { ...input, attempt: n + 1, gradedAt: at, gradedBy: 'owner' });
  const overflowApi = assessmentHandlers({ viewer: async () => actor, admin: async () => actor, db: () => overflow.db, invalidate: () => {}, error: error => Response.json({ error: String(error) }, { status: 400 }) });
  assert.equal((await overflowApi.GET(new Request('http://localhost/api/kpi/assessments?cycle=' + cycle))).status, 400, 'Never silently truncate history');
  const rules = readFileSync('firestore.rules', 'utf8');
  for (const collection of ['course_results', 'kpi_manual_versions', 'staff_assessments']) {
    const match = rules.match(new RegExp('match /' + collection + '/\\{[^}]+\\} \\{([\\s\\S]*?)\\n    \\}'))?.[1] ?? '';
    // Manual history carries base salaries → admin + the employee herself; the others are manager-visible.
    if (collection === 'kpi_manual_versions') {
      assert.ok(match.includes('isAdmin() || resource.data.uid == request.auth.uid'));
      assert.ok(!match.includes('isTeamLeader()'), 'salary history must not be readable by managers');
    } else assert.ok(match.includes('isAdmin() || isTeamLeader() || resource.data.uid == request.auth.uid'));
    assert.ok(match.includes('allow write: if false'));
  }
  const indexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8')).indexes.filter((index: Row) => index.collectionGroup === 'staff_assessments');
  assert.equal(indexes.length, 4);
  console.log('KPI provenance passed: labels, atomic manual merge/history, latest attempts/fallback, token-scoped GET, numbering and course history');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
