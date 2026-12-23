import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { alertNoCredit } from '../sanad/ops/budget-alerts';
import { alertOps, opsAlertId, safeOpsText, type OpsAlert, type OpsAlertDeps } from '../sanad/ops/alert';

async function main() {
  const docs = new Map<string, unknown>();
  let tail = Promise.resolve(), claims = 0;
  const db = { doc: (path: string) => ({ path }),
    collection: (name: string) => ({ add: async (data: unknown) => { docs.set(`${name}/${docs.size}`, data); } }),
    runTransaction: (work: (tx: unknown) => Promise<unknown>) => {
    const run = tail.then(() => work({
      get: async (ref: { path: string }) => ({ exists: docs.has(ref.path) }),
      create: (ref: { path: string }, data: unknown) => { assert(!docs.has(ref.path)); claims++; docs.set(ref.path, data); },
    }));
    tail = run.then(() => undefined); return run;
  } } as unknown as Firestore;
  const delivered: { channel: string; text: string }[] = [];
  const deps: OpsAlertDeps = { db, adminIds: async () => ['resolved-admin-a', 'resolved-admin-b'],
    bell: async (uid, a) => { delivered.push({ channel: uid, text: a.bodyAr }); },
    push: async a => { delivered.push({ channel: 'push', text: a.bodyAr }); },
    alertOwner: async text => { delivered.push({ channel: 'wa', text }); return { ok: true }; } };
  const alert: OpsAlert = { key: 'daily_customer-opaque_2026-12-08', titleAr: 'سند متوقف',
    bodyAr: 'المشترك (…0207)، بريد customer@example.test ورقم +201001234567. الفترة 2026-12-01', link: '/dashboard/sanad/daily' };
  await Promise.all(Array.from({ length: 12 }, () => alertOps(deps, alert)));
  assert.equal(claims, 1);
  assert.deepEqual(delivered.map(d => d.channel).sort(), ['resolved-admin-a', 'resolved-admin-b', 'push', 'wa'].sort());
  for (const { text } of delivered) {
    assert(!text.includes('customer@example.test')); assert(!text.includes('201001234567'));
    assert(text.includes('…0207')); assert(text.includes('2026-12-01'));
  }
  const persisted = JSON.stringify([...docs]);
  assert(!persisted.includes(alert.key) && !persisted.includes(alert.bodyAr) && !persisted.includes('customer-opaque'));
  assert(docs.has(`sanad_ops_alerts/${opsAlertId(alert.key)}`));
  assert(!safeOpsText('رقم ٠١٠٠١٢٣٤٥٦٧ وبريد customer%40example.test').includes('٠١٠٠١٢٣٤٥٦٧'));
  for (const failed of ['bell', 'push', 'wa', 'adminIds']) {
    delivered.length = 0;
    await assert.doesNotReject(alertOps({ ...deps,
      ...(failed === 'bell' ? { bell: async () => { throw new Error('private CV text must not be logged'); } } : {}),
      ...(failed === 'push' ? { push: async () => { throw new Error('private'); } } : {}),
      ...(failed === 'wa' ? { alertOwner: async () => ({ ok: false as const, reason: 'send_failed' as const }) } : {}),
      ...(failed === 'adminIds' ? { adminIds: async () => { throw new Error('private'); } } : {}),
    }, { ...alert, key: failed }));
    assert(delivered.some(d => d.channel === (failed === 'push' ? 'wa' : 'push')), 'independent channel survives');
  }
  delivered.length = 0;
  await alertOps(deps, { ...alert, key: 'session-down' }, { whatsapp: false });
  assert(!delivered.some(d => d.channel === 'wa'));
  await alertOps({ ...deps, bell: undefined }, { ...alert, key: 'default-server-bell' });
  const notifications = [...docs].filter(([path]) => path.startsWith('notifications/')).map(([, data]) => data as Record<string, unknown>);
  assert.deepEqual(notifications.map(n => n.userId).sort(), ['resolved-admin-a', 'resolved-admin-b']);
  assert(notifications.every(n => n.isRead === false && n.createdAt instanceof Date && n.link === '/dashboard/sanad/daily'));
  await assert.doesNotReject(alertOps({ ...deps, db: { doc: () => { throw new Error('store failed'); } } as unknown as Firestore }, alert));
  // The prepaid AI balance ran out mid-campaign (2026-12-23) and nobody was told: one alert per six hours, on every channel, naming no customer.
  {
    delivered.length = 0;
    const live = { ...deps, runtime: { enabled: true, killed: false, dryRun: false } as never }, at = Date.UTC(2026, 11, 23, 8, 0);
    for (let i = 0; i < 5; i++) await alertNoCredit(live, { provider: 'gemini-paid', nowMs: at + i * 60_000 });
    assert.equal(delivered.filter(d => d.channel === 'wa').length, 1); assert.match(delivered.find(d => d.channel === 'wa')!.text, /رصيد/u);
    await alertNoCredit(live, { provider: 'gemini-paid', nowMs: at + 7 * 3_600_000 });
    assert.equal(delivered.filter(d => d.channel === 'wa').length, 2);
    await alertNoCredit({ ...live, runtime: { enabled: true, killed: false, dryRun: true } as never }, { provider: 'other', nowMs: at });
    assert.equal(delivered.filter(d => d.channel === 'wa').length, 2);
  }
  console.log('✓ ops alerts: concurrent claim-once, admin bell + push + WhatsApp, independent failures, PII-free bodies/proofs');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
