import { can } from '../access/capabilities';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { businessStartOfDayMsForYmd, businessYmd } from '../tz';
import { DEFAULT_WRITE_OFF_MS } from '../receivables-policy';

// بنشغّل نفس كود السيرفر مع بدائل محلية — مفيش اتصال بفايرستور أو WAHA.
function load(file: string, mocks: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const compiled = transpileModule(readFileSync(resolve(file), 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, any> = {};
  runInNewContext(compiled, { exports, require: (name: string) => {
    assert.ok(name in mocks, `unexpected dependency: ${name}`);
    return mocks[name];
  }, console, Date, ...globals });
  return exports;
}
class Timestamp {
  constructor(private ms: number) {}
  static fromMillis(ms: number) { return new Timestamp(ms); }
  static now() { return new Timestamp(Date.now()); }
  toMillis() { return this.ms; }
  toDate() { return new Date(this.ms); }
}
const snap = (data?: Record<string, any>) => ({ exists: !!data, data: () => data });

async function main() {
  let now = Date.now();
  let settingsReads = 0;
  let settingsData: Record<string, any> | undefined;
  let taskReads = 0;
  const closes = new Map<string, Record<string, any>>();
  const old = Timestamp.fromMillis(DEFAULT_WRITE_OFF_MS - 1);
  const tasks = [
    { taskDate: old, financialRemaining: 100 },
    { createdAt: old, financialTotal: 80, financialPaid: 30 },
    { taskDate: Timestamp.fromMillis(DEFAULT_WRITE_OFF_MS), createdAt: old, financialRemaining: 999 },
    { taskDate: old, status: 'cancelled', financialRemaining: 999 },
  ];
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ id, get: async () => {
        if (name === 'settings') { settingsReads++; return snap(settingsData); }
        return snap(closes.get(id));
      } }),
      where: () => ({ get: async () => { taskReads++; return { docs: tasks.map(data => ({ data: () => data })) }; } }),
    }),
    runTransaction: async (fn: any) => fn({ get: (ref: any) => ref.get(), set: (ref: any, data: any) => closes.set(ref.id, data) }),
  };
  const helper = load('src/lib/server/receivables-settings.ts', {
    'firebase-admin/firestore': { Timestamp },
    '@/lib/firebase-admin': { getAdminDb: () => db },
    '@/lib/receivables-policy': { DEFAULT_WRITE_OFF_MS },
  }, { Date: class extends Date { static now() { return now; } } });
  const defaults = await helper.getReceivablesSettings();
  assert.equal(defaults.writeOffBefore.toMillis(), DEFAULT_WRITE_OFF_MS);
  assert.equal(defaults.monthlyClose, true);
  settingsData = { writeOffBefore: Timestamp.fromMillis(DEFAULT_WRITE_OFF_MS + 1), monthlyClose: false };
  await helper.getReceivablesSettings();
  assert.equal(settingsReads, 1, 'settings are cached');
  now += 60_001;
  assert.equal((await helper.getReceivablesSettings()).monthlyClose, false);
  assert.equal(settingsReads, 2, 'cache expires after 60 seconds');
  assert.equal(await helper.getFrozenReceivablesTotal(defaults.writeOffBefore, 'owner'), 150);
  tasks[0].financialRemaining = 0;
  assert.equal(await helper.getFrozenReceivablesTotal(defaults.writeOffBefore, 'owner'), 150, 'later payments cannot rewrite the frozen total');
  assert.equal(taskReads, 1);
  assert.equal(closes.get(String(DEFAULT_WRITE_OFF_MS))?.closedBy, 'owner');
  console.log('  ✓ settings defaults/cache and immutable receivable close total');

  class NextResponse {
    constructor(public body: any, public status = 200) {}
    static json(body: any, options?: { status?: number }) { return new NextResponse(body, options?.status); }
  }
  let role = 'moderator';
  let writes = 0;
  let audited = 0;
  let invalidated = 0;
  const route = load('src/app/api/finance/receivables-settings/route.ts', {
    'next/server': { NextResponse }, 'firebase-admin/firestore': { Timestamp },
    '@/lib/api-auth': { requireCapability: async (_request: unknown, capability: string) => (assert.equal(capability, 'finance.receivables'), can({ role }, capability))
      ? ({ uid: 'owner', role, name: 'Owner', access: { role } })
      : NextResponse.json({ error: 'forbidden' }, { status: 403 }) },
    '@/lib/firebase-admin': { getAdminDb: () => ({ collection: () => ({ doc: () => ({ set: async (value: any) => {
      assert.ok(value.writeOffBefore instanceof Timestamp);
      assert.equal(value.updatedBy, 'owner'); writes++;
    } }) }) }) },
    '@/lib/audit/audit-log': { recordAudit: async (entry: any) => { assert.equal(entry.actorUid, 'owner'); audited++; } },
    '@/lib/server/receivables-settings': {
      getReceivablesSettings: async () => defaults,
      clearReceivablesSettingsCache: () => invalidated++,
      getFrozenReceivablesTotal: async () => 150,
    },
    '@/lib/tz': { businessStartOfDayMsForYmd, businessYmd },
  });
  const request = (body: any) => ({ json: async () => body });
  assert.equal((await route.GET(request(null))).status, 403);
  assert.equal((await route.PUT(request({ writeOffBefore: '2026-10-08', monthlyClose: true }))).status, 403);
  assert.equal(writes, 0);
  role = 'admin';
  for (const body of [null, {}, { writeOffBefore: '2026-02-30', monthlyClose: true }, { writeOffBefore: '2026-10-08', monthlyClose: 'true' }]) {
    assert.equal((await route.PUT(request(body))).status, 400);
  }
  assert.equal(writes, 0, 'invalid input has no writes');
  assert.equal((await route.PUT(request({ writeOffBefore: '2026-10-08', monthlyClose: true }))).status, 200);
  assert.equal(writes, 1);
  assert.equal(audited, 1);
  assert.equal(invalidated, 1);
  console.log('  ✓ finance settings enforce admin, validate dates, audit and invalidate cache');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
