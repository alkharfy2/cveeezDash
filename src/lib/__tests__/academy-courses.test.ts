import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import ts from 'typescript';
import { assessmentManager } from '../kpi/assessments';
import { recordCourseResult } from '../kpi/server/course-assessment';

const courses = [
  { id: 'active', active: true, archivedAt: null },
  { id: 'inactive', active: false, archivedAt: null },
  { id: 'archived', active: true, archivedAt: true },
];
const rows = courses.flatMap(c => ['own', 'other'].map(uid => ({ courseId: c.id, uid })));
let actor = { uid: 'own', role: 'moderator', access: { grants: [] as string[] } };
const filtersRead: [string, unknown][][] = [];
const wrap = (value: any) => ({ id: value.id, data: () => ({ ...value, examDate: { toDate: () => new Date(0) } }) });
class Query {
  constructor(readonly name: string, readonly filters: [string, unknown][] = []) {}
  limit(cap: number) { assert.ok(cap === 101 || cap === 501 || cap === 201); return this; }
  where(field: string, op: string, value: unknown) {
    assert.equal(op, '==');
    return new Query(this.name, [...this.filters, [field, value]]);
  }
  async get() {
    if (this.name === 'courses') assert.ok(this.filters.some(([field, value]) => field === 'archivedAt' && value === null), 'Archived courses excluded before the bounded read');
    if (this.name === 'course_results') {
      assert.ok(this.filters.some(([field]) => field === 'courseId'), 'Results must be bounded by listed courses');
      filtersRead.push(this.filters);
    }
    const values = this.name === 'courses' ? courses : this.name === 'course_results' ? rows : [];
    return { docs: values.filter((row: any) => this.filters.every(([key, value]) => row[key] === value)).map(wrap) };
  }
}
class ResponseMock {
  static json(body: unknown, init?: { status: number }) { return { body, status: init?.status ?? 200 }; }
}
const moduleMock = { exports: {} as { GET: (request: Request) => Promise<any>; POST: (request: Request) => Promise<any> } };
const requireMock = (name: string) => {
  if (name === 'next/server') return { NextResponse: ResponseMock };
  if (name === '@/lib/api-auth') return { requireCapability: async () => actor };
  if (name === '@/lib/firebase-admin') return { getAdminDb: () => ({ collection: (name: string) => new Query(name) }) };
  if (name === '@/lib/access/capabilities') return { can: (access: typeof actor.access) => access.grants.includes('academy.manage') };
  if (name === '@/lib/kpi/server/scorecard-sources') return { invalidateStatementCycle: () => {} };
  if (name === '@/lib/kpi/cycle') return { TEAM_READ_CAP: 200 };
  if (name === '@/lib/kpi/assessments') return { assessmentManager };
  if (name === '@/lib/kpi/server/course-assessment') return { recordCourseResult };
  if (name === 'zod') return require('zod');
  throw new Error(name);
};
const filename = 'src/app/api/academy/courses/route.ts';
const output = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
new Script('(function(require,module,exports){' + output + '\n})').runInThisContext()(requireMock, moduleMock, moduleMock.exports);
async function main() {
  const request = new Request('http://localhost/api/academy/courses?uid=other');
  const own = (await moduleMock.exports.GET(request)).body;
  assert.deepEqual(own.results.map((r: any) => [r.courseId, r.uid]), [['active', 'own']]);
  for (const mode of ['admin', 'manager']) {
    actor.role = mode === 'admin' ? 'admin' : 'team_leader';
    actor.access.grants = mode === 'manager' ? ['academy.manage'] : [];
    filtersRead.length = 0;
    const all = (await moduleMock.exports.GET(request)).body;
    assert.equal(all.manage, true);
    assert.equal(all.results.length, 4);
    assert.ok(all.results.every((r: any) => r.courseId !== 'archived'));
    assert.ok(filtersRead.every(filters => !filters.some(([field]) => field === 'uid')));
  }
  for (let i = 0; i < 110; i++) courses.push({ id: 'archive-' + i, active: true, archivedAt: true });
  assert.equal((await moduleMock.exports.GET(request)).status, 200, 'Archives do not consume the ceiling');
  for (let i = 0; i < 100; i++) courses.push({ id: 'extra-' + i, active: true, archivedAt: null });
  assert.equal((await moduleMock.exports.GET(request)).status, 400, 'Non-archived overflow is explicit');
  courses.splice(3);
  actor.role = 'moderator';
  actor.access.grants = ['academy.manage'];
  const granted = (await moduleMock.exports.GET(request)).body;
  assert.equal(granted.manage, true);
  assert.equal(granted.results.length, 2);
  assert.ok(granted.results.every((row: any) => row.uid === 'own'), 'A management grant cannot reveal peer scores to an employee');
  const post = () => new Request('http://localhost/api/academy/courses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'result', courseId: 'active', uid: 'other', passed: true }) });
  assert.equal((await moduleMock.exports.POST(post())).status, 403, 'Employee management grants cannot write assessment results');
  actor.role = 'team_leader';
  assert.equal((await moduleMock.exports.POST(post())).status, 403, 'Course assessment writes are admin only');
  console.log('Academy course results passed: token identity, admin/manager access, employee grants and listed course bounds');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
