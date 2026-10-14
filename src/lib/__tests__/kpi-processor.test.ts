import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Script } from 'node:vm';
import ts from 'typescript';
import type { processKpi as Processor } from '../kpi/server/processor';
import { businessStartOfDayMsForYmd } from '../tz';

type Data = Record<string, any>;
type Filter = [
  string,
  string,
  any
];
const rows = new Map<string, Map<string, Data>>();
const writes: {
  collection: string;
  id: string;
  value: Data;
}[] = [];
const reads: {
  collection: string;
  filters: Filter[];
}[] = [];
const store = (name: string) => {
  let value = rows.get(name);
  if (!value) {
    value = new Map();
    rows.set(name, value);
  }
  return value;
};
function validate(value: unknown, parentArray = false): void {
  assert.notEqual(value, undefined, 'Firestore payload must not contain undefined');
  if (Array.isArray(value)) {
    assert.equal(parentArray, false, 'Firestore does not support nested arrays');
    value.forEach(v => validate(v, true));
  }
  else {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(v => validate(v));
    }
  }
}
class Query {
  constructor(readonly name: string, readonly filters: Filter[] = [], readonly orders: [
    string,
    string
  ][] = [], readonly maximum = Infinity, readonly after?: any[]) {
  }
  where(field: string, op: string, value: any) {
    return new Query(this.name, [...this.filters, [field, op, value]], this.orders, this.maximum, this.after);
  }
  orderBy(field: string, direction = 'asc') {
    return new Query(this.name, this.filters, [...this.orders, [field, direction]], this.maximum, this.after);
  }
  limit(maximum: number) {
    return new Query(this.name, this.filters, this.orders, maximum, this.after);
  }
  startAfter(...values: any[]) {
    const after = values[0]?.data
      ? this.orders.map(([field]) => field === '__name__' ? values[0].id : values[0].data()[field])
      : values;
    return new Query(this.name, this.filters, this.orders, this.maximum, after);
  }
  async get() {
    if (this.name === 'shift_overrides') {
      assert.equal(this.filters.length, 2, 'Overrides must have lower and upper date bounds');
      assert.equal(this.filters[0][0], '__name__');
      assert.equal(this.filters[1][0], '__name__');
    }
    reads.push({ collection: this.name, filters: this.filters });
    let docs = [...store(this.name)].map(([id, value]) => ({ id, data: () => value }));
    const fieldValue = (d: typeof docs[number], field: string) => field === '__name__' ? d.id : d.data()[field];
    docs
      = docs.filter(d => this.filters.every(([field, op, value]) => {
        const actual = fieldValue(d, field);
        if (op === '==') {
          return actual === value;
        }
        if (op === '>=') {
          return actual >= value;
        }
        if (op === '<') {
          return actual < value;
        }
        if (op === 'array-contains') {
          return actual?.includes(value);
        }
        if (op === 'in') {
          return (value as unknown[]).includes(actual);
        }
        throw new Error('Unexpected query operator: ' + op);
      }));
    docs.sort((a, b) => {
      for (const [field, direction] of this.orders) {
        const av = fieldValue(a, field);
        const bv = fieldValue(b, field);
        if (av !== bv) {
          return (av < bv ? -1 : 1) * (direction === 'desc' ? -1 : 1);
        }
      }
      return 0;
    });
    if (this.after) {
      docs
        = docs.filter(d => {
          for (let i = 0; i < this.orders.length; i++) {
            const actual = fieldValue(d, this.orders[i][0]);
            if (actual !== this.after![i]) {
              return actual > this.after![i];
            }
          }
          return false;
        });
    }
    docs = docs.slice(0, this.maximum);
    return {
      docs,
      size: docs.length,
      forEach: (fn: (d: typeof docs[number]) => void) => docs.forEach(fn)
    };
  }
  doc(id: string) {
    return {
      get: async () => ({ exists: store(this.name).has(id), data: () => store(this.name).get(id) }),
      set: async (value: Data, options?: {
        merge: boolean;
      }) => {
        validate(value);
        writes.push({
          collection: this.name,
          id,
          value
        });
        store(this.name).set(id, options?.merge ? { ...store(this.name).get(id), ...value } : value);
      },
    };
  }
}
function loadServer(file = 'processor.ts'): Data {
  const filename = resolve('src/lib/kpi/server/' + file);
  const localRequire = createRequire(filename);
  const output = ts.transpileModule(
    readFileSync(filename, 'utf8'),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }
  ).outputText;
  const module = {
    exports: {} as {
      processKpi: typeof Processor;
    }
  };
  const requireMock = (name: string) => {
    if (name === 'firebase-admin/firestore') {
      return { Timestamp: { fromMillis: (ms: number) => ms }, FieldPath: { documentId: () => '__name__' } };
    }
    if (name === '../../firebase-admin') {
      return { getAdminDb: () => ({ collection: (n: string) => new Query(n) }) };
    }
    if (name === '../../shift-service') {
      return {
        getShiftConfig: async () => ({
          morning: { startHour: 0, endHour: 24 },
          evening: { startHour: 0, endHour: 24 },
          night: { startHour: 0, endHour: 24 },
        })
      };
    }
    return localRequire(name);
  };
  new Script('(function(require, module, exports) {' + output + '\n})', { filename })
    .runInThisContext()(
      requireMock,
      module,
      module.exports
    );
  return module.exports;
}
async function main() {
  const server = loadServer();
  const context = await server.createContext();
  const beforeOverrides = reads.length;
  await context.loadOverrides('2026-10-03', '2026-10-03');
  assert.equal(reads.length - beforeOverrides, 4, 'Load only touched and overnight/adjacent days');
  await context.loadOverrides('2026-10-03', '2026-10-03');
  assert.equal(reads.length - beforeOverrides, 4, 'Cache override reads for the run');
  reads.length = 0;
  const processKpi = server.processKpi as typeof Processor;
  const uid = 'Abcdefghijklmnopqrstuvwxyz12';
  const otherUid = 'Zbcdefghijklmnopqrstuvwxyz12';
  const start = businessStartOfDayMsForYmd('2026-10-03') + 10 * 3600000;
  const receipt = start + 40 * 60000;
  const source = store('gateway_messages');
  for (const id of [uid, otherUid]) {
    store('users').set(id, { role: 'moderator', shiftSchedule: { saturday: { morning: true } } });
  }
  source.set('a', {
    conversationId: 'c',
    direction: 'inbound',
    timestamp: start,
    createdAt: receipt
  });
  source.set(
    'b',
    {
      conversationId: 'c',
      direction: 'outbound',
      timestamp: receipt + 60000,
      createdAt: receipt + 60000,
      sentBy: otherUid,
      text: 'لحظة'
    }
  );
  source.set(
    'c',
    {
      conversationId: 'c',
      direction: 'outbound',
      timestamp: receipt + 300000,
      createdAt: receipt + 300000,
      sentBy: uid,
      text: '123456789012345'
    }
  );
  source.set(
    'pre-epoch',
    {
      conversationId: 'ignored',
      direction: 'inbound',
      timestamp: businessStartOfDayMsForYmd('2026-09-30'),
      createdAt: receipt
    }
  );
  const options = {
    apply: true,
    fromMs: start,
    toMs: receipt + 600000,
    deadline: Infinity
  };
  await processKpi(options);
  const event = [...store('reply_events').values()][0];
  assert.equal(store('reply_events').size, 1);
  assert.equal(event.waitSec, 300);
  assert.deepEqual(event.uids, [uid, otherUid].sort());
  const daily = store('kpi_daily').get('2026-10-03__' + uid)!;
  assert.deepEqual(daily.activeIntervals, [{ s: receipt + 300000, e: receipt + 900000 }]);
  assert.equal(daily.presenceAvailable, false);
  assert.equal(daily.quietMinutes, 0);
  assert.equal(daily.activeMinutesFromReplies, 10);
  store('presence_minutes').set('2026-10-03_' + uid, { open: [600, 601, 642, 645, 646] });
  // تأخير البداية بييجي من سجل الحضور نفسه (lateMinutes) — مش حساب موازي.
  store('employee_attendance').set('2026-10-03_' + uid, { checkInAt: { toMillis: () => businessStartOfDayMsForYmd('2026-10-03') + 12 * 60000 }, lateMinutes: 12 });
  await processKpi(options);
  const withPresence = store('kpi_daily').get('2026-10-03__' + uid)!;
  assert.equal(withPresence.presenceAvailable, true);
  assert.equal(withPresence.activeMinutesFromReplies, 10);
  assert.equal(withPresence.quietMinutes, 2);
  assert.equal(withPresence.activeMinutes, 12);
  assert.equal(withPresence.lateStartMinutes, 12);
  assert.equal(store('kpi_daily').get('2026-10-03___team')?.answered, 1);
  assert.equal(reads.filter(r => r.collection === 'reply_events' && r.filters[0]?.[0] === 'ymd').length, 2);
  const oldWriteCount = writes.filter(w => w.collection === 'reply_events').length;
  await processKpi(options);
  assert.equal(writes.filter(w => w.collection === 'reply_events').length, oldWriteCount);
  console.log('  ✓ receipt scans, epoch filtering, safe payloads, cached day events and unchanged-event writes');
  // Imported earlier inbound changes the deterministic event id; the old event must remain superseded.
  source.set(
    'imported',
    {
      conversationId: 'c',
      direction: 'inbound',
      timestamp: start - 60000,
      createdAt: receipt + 700000
    }
  );
  await processKpi({
    apply: true,
    fromMs: receipt + 600000,
    toMs: receipt + 800000,
    deadline: Infinity
  });
  assert.equal(store('reply_events').size, 2);
  assert.equal([...store('reply_events').values()].filter(e => e.superseded).length, 1);
  assert.equal(store('kpi_daily').get('2026-10-03__' + uid)?.firstReplies.count, 1);
  assert.equal(store('kpi_daily').get('2026-10-03___team')?.episodes, 1);
  console.log('  ✓ late imported messages supersede old boundaries without duplicate rollups');

  source.set('c', { ...source.get('c'), timestamp: receipt + 300000 + 86400000,
    createdAt: receipt + 900000 });
  await processKpi({ apply: true, fromMs: receipt + 800000, toMs: receipt + 2 * 86400000, deadline: Infinity });
  assert.equal(store('kpi_daily').get('2026-10-03__' + uid)?.firstReplies.count, 0);
  assert.equal(store('kpi_daily').get('2026-10-04__' + uid)?.firstReplies.count, 1);
  assert.equal(store('kpi_daily').get('2026-10-03___team')?.episodes, 0);
  assert.equal(store('kpi_daily').get('2026-10-04___team')?.episodes, 1);
  const report = await loadServer('cycle-report.ts').cycleReport('2026-10', { uid, role: 'admin' }, uid);
  assert.equal(report.events.length, 1);
  assert.equal(report.teamCounters.episodes, 1);
  assert.ok(reads.some(r => r.collection === 'reply_events'
    && r.filters.some(([field, op, value]) => field === 'uids' && op === 'array-contains' && value === uid)));
  console.log('  ✓ moved events refresh both days; cycle detail filters uid and excludes superseded events');

  // Equal receipt times use the document-id tiebreaker across 500-row batches.
  const tied = store('messenger_messages');
  for (let i = 0; i < 501; i++) {
    tied.set(String(i).padStart(3, '0'), {
      direction: 'inbound',
      timestamp: start,
      createdAt: receipt
    });
  }
  const first = await processKpi({
    apply: false,
    fromMs: receipt,
    toMs: receipt + 1,
    deadline: Infinity
  });
  assert.equal(first.progress.messenger_messages.lastId, '499');
  assert.equal(first.more, true);
  const second = await processKpi({
    apply: false,
    fromMs: receipt,
    toMs: receipt + 1,
    progress: first.progress,
    deadline: Infinity
  });
  assert.equal(second.scanned, 1);
  assert.equal(second.progress.messenger_messages.lastId, '500');
  console.log('  ✓ 500-row receipt cursor batches retain equal-time messages');

  rows.clear();
  store('users').set(uid, { role: 'moderator' });
  const cases = [
    { id: 'human', assignmentLog: [{ to: uid, at: receipt }], expected: uid },
    { id: 'before', assignmentLog: [{ to: uid, at: receipt + 1 }], expected: null },
    { id: 'ai', assignmentLog: [{ to: 'AI', at: receipt }], expected: null },
    { id: 'unassigned', assignmentLog: [{ to: null, at: receipt }], expected: null },
    { id: 'escalation', escalationHistory: [{ to: uid, at: receipt }], expected: uid },
  ];
  for (const fixture of cases) {
    store('gateway_conversations').set(fixture.id, { ...fixture, assignedModerator: otherUid });
    store('gateway_messages').set(fixture.id, {
      conversationId: fixture.id, direction: 'inbound', timestamp: start, createdAt: receipt,
      assigneeUid: otherUid,
    });
  }
  await processKpi(options);
  for (const fixture of cases) {
    const event = [...store('reply_events').values()].find(e => e.conversationId === fixture.id)!;
    assert.equal(event.assigneeUid, fixture.expected, fixture.id);
    assert.equal(event.metricUid, fixture.expected, fixture.id);
  }
  assert.equal(store('kpi_daily').get('2026-10-03__' + uid)?.unanswered, 2);
  assert.equal(store('kpi_daily').get('2026-10-03___team')?.unanswered, 5);
  console.log('  ✓ first-seen historical holders credit unanswered episodes without guessing current ownership');
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
