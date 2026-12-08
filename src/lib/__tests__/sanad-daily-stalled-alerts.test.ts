import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import type { Allocation } from '../sanad/alloc/types';
import { cairoAt } from '../sanad/alloc/config';
import { alertMissingDailyDigests } from '../sanad/daily/stalled-alerts';

async function main() {
  const ymd = '2026-12-03', digestAtMs = cairoAt(ymd, '10:30'), convId = 'gateway_missing';
  const docs = new Map<string, Record<string, unknown>>([
    [`sanad_conversations/${convId}`, { transport: 'gateway', gateway: { conversationId: 'gw_201000000207' },
      state: { owner: 'sanad', stage: 'active', consent: {}, paid: {} } }],
  ]);
  let reads = 0;
  const doc = (path: string) => ({ path, get: async () => {
    reads++; return { exists: docs.has(path), data: () => docs.get(path) };
  }, update: async (data: Record<string, unknown>) => { docs.set(path, { ...docs.get(path), ...data }); } });
  const db = { doc, collection: (path: string) => ({ doc: (id: string) => doc(`${path}/${id}`) }),
    getAll: async (...refs: ReturnType<typeof doc>[]) => {
      assert(refs.length <= 200, 'watchdog point reads are bounded by the existing allocation page');
      return Promise.all(refs.map(ref => ref.get()));
    },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      get: (ref: ReturnType<typeof doc>) => ref.get(),
      create: (ref: ReturnType<typeof doc>, data: Record<string, unknown>) => {
        assert(!docs.has(ref.path)); docs.set(ref.path, data);
      },
    }),
  } as unknown as Firestore;
  const allocations = [{ convId, digestYmd: ymd, state: 'reserved', scope: 'test' }] as Allocation[];
  const sent: string[] = [];
  const bells: string[] = [], pushes: string[] = [];
  const deps = { db, adminIds: async () => ['synthetic-admin'],
    bell: async (_uid: string, alert: { bodyAr: string }) => { bells.push(alert.bodyAr); },
    push: async (alert: { bodyAr: string }) => { pushes.push(alert.bodyAr); },
    alertOwner: async (text: string) => { sent.push(text); return { ok: true as const }; } };
  await alertMissingDailyDigests(deps, allocations, { ymd, digestAtMs, atMs: digestAtMs + 60 * 60_000 - 1 });
  assert.equal(reads, 0, 'before +60 minutes no watchdog reads or sends'); assert.equal(sent.length, 0);
  const digestPath = `sanad_digests/${convId}_${ymd}`;
  docs.set(digestPath, { status: 'built' });
  await alertMissingDailyDigests(deps, allocations, { ymd, digestAtMs, atMs: digestAtMs + 60 * 60_000 });
  assert.equal(sent.length, 0, 'an existing digest suppresses the alert');
  docs.delete(digestPath);
  await alertMissingDailyDigests(deps, allocations, { ymd, digestAtMs, atMs: digestAtMs + 60 * 60_000 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0], '⚠️ سند 🧪: قايمة النهارده ماطلعتش لمشترك (…0207)\nالسبب: عدّى أكتر من ساعة على ميعاد القايمة ولسه ماتجهزتش\nافتح «متابعة اليوم»: https://dash.cveeez.net/dashboard/sanad/daily');
  assert.equal(docs.get(`sanad_alerts/daily_stalled_${convId}_${ymd}`)?.reason, 'digest_missing');
  assert.equal(docs.get(`sanad_alerts/daily_stalled_${convId}_${ymd}`)?.sent, true);
  await alertMissingDailyDigests(deps, allocations, { ymd, digestAtMs, atMs: digestAtMs + 65 * 60_000 });
  assert.equal(sent.length, 1, 'a second tick shares the once-per-subscriber-per-day claim');
  assert.equal(bells.length, 1); assert.equal(pushes.length, 1);
  assert(!bells[0].includes('201000000207')); assert(bells[0].includes('…0207'));
  const beforeExcluded = reads;
  await alertMissingDailyDigests(deps, allocations.map(a => ({ ...a, state: 'released' })), { ymd, digestAtMs, atMs: digestAtMs + 65 * 60_000 });
  await alertMissingDailyDigests(deps, allocations.map(a => ({ ...a, digestYmd: '2026-12-02' })), { ymd, digestAtMs, atMs: digestAtMs + 65 * 60_000 });
  assert.equal(reads, beforeExcluded, 'released allocations and other days need no reads');
  console.log('✓ missing digest grace boundary, present digest, bounded reads, owner copy and daily dedupe');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
