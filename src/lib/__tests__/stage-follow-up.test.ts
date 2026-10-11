import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_STAGE_FOLLOW_UP, normalizeStageFollowUp, nextFollowUp, dueAfterSend, renderFollowUpText, inSendingHours, stageFollowUpSchema } from '../whatsapp/stage-follow-up';
import { runStageFollowUps, FOLLOW_UP_SENDER, DUE_FIELD, type RunDeps } from '../whatsapp/stage-follow-up-run';
import { classifyActor } from '../kpi/actor';
import { isHumanSender } from '../whatsapp/ownership';

const H = 3_600_000;
const T0 = Date.UTC(2026, 9, 11, 9, 0); // 12:00 Cairo
const on = { ...DEFAULT_STAGE_FOLLOW_UP, enabled: true };
const thinking = (extra: Record<string, unknown> = {}) => ({ stageOverride: 'thinking', stageSource: 'moderator', lastMessageAt: T0, lastMessageDirection: 'outbound', ...extra });

// ── settings ──
assert.equal(DEFAULT_STAGE_FOLLOW_UP.enabled, false, 'ships OFF');
assert.deepEqual(DEFAULT_STAGE_FOLLOW_UP.steps.map(s => s.afterHours), [12, 24, 48, 96, 192, 384, 720, 1440]);
assert.equal(normalizeStageFollowUp({ enabled: true, startHour: 22, endHour: 10 }).enabled, false, 'invalid stored settings fall back OFF');
assert.equal(normalizeStageFollowUp({ enabled: true }).enabled, true);
assert.equal(stageFollowUpSchema.safeParse({ ...on, steps: [{ afterHours: 24, text: 'aa' }, { afterHours: 12, text: 'bb' }] }).success, false, 'steps must increase');
assert.equal(stageFollowUpSchema.safeParse({ ...on, dailyCapPerNumber: 81 }).success, false, 'never above the shared 80/number cap');
assert.equal(inSendingHours(9, on), false); assert.equal(inSendingHours(10, on), true); assert.equal(inSendingHours(22, on), false);

// ── text ──
assert.equal(renderFollowUpText('أهلاً {الاسم} 👋 إزيك', 'أحمد محمد'), 'أهلاً أحمد 👋 إزيك');
assert.equal(renderFollowUpText('أهلاً {الاسم} 👋 إزيك', ''), 'أهلاً 👋 إزيك');
assert.equal(renderFollowUpText('{الاسم}، حبيت أطمّن', '+20 100 123 4567'), 'حبيت أطمّن', 'a phone number is not a name');

// ── planner ──
assert.equal(nextFollowUp(thinking({ stageSource: undefined }), on, T0 + 13 * H).send, false, 'legacy migration «thinking» never triggers');
assert.equal(nextFollowUp(thinking({ stageOverride: 'in_conversation' }), on, T0 + 13 * H).send, false);
assert.equal(nextFollowUp(thinking({ optedOut: true }), on, T0 + 13 * H).send, false);
assert.equal(nextFollowUp(thinking({ tags: ['completed'] }), on, T0 + 13 * H).send, false, 'a registered sale beats the classification');
const waiting = nextFollowUp(thinking({ lastMessageDirection: 'inbound' }), on, T0 + 20 * H);
assert.equal(waiting.send, false); assert.equal(!waiting.send && waiting.reason, 'customer_waiting');
assert.equal(!waiting.send && waiting.dueAt, T0 + 32 * H, 'waiting: rechecked no sooner than step 1 could fall due');
const early = nextFollowUp(thinking(), on, T0 + 11 * H);
assert.equal(!early.send && early.dueAt, T0 + 12 * H);
const first = nextFollowUp(thinking(), on, T0 + 12 * H);
assert.equal(first.send && first.step, 0);
// After step 1 was sent at +12h, step 2 is due at +24h from the anchor (spacing 12h also satisfied).
const sent1 = { anchorMs: T0, sent: 1, lastSentAt: T0 + 12 * H, failures: 0, done: false };
assert.equal(dueAfterSend(T0, 0, T0 + 12 * H, on), T0 + 24 * H);
assert.equal(nextFollowUp(thinking({ lastMessageAt: T0 + 12 * H, stageFollowUp: sent1 }), on, T0 + 23 * H).send, false);
assert.equal((r => r.send && r.step)(nextFollowUp(thinking({ lastMessageAt: T0 + 12 * H, stageFollowUp: sent1 }), on, T0 + 24 * H)), 1);
// Classified late (the last message is 10 days old): steps keep their own spacing, never a burst.
const late = { anchorMs: T0, sent: 1, lastSentAt: T0 + 240 * H, failures: 0, done: false };
const lateNext = nextFollowUp(thinking({ lastMessageAt: T0 + 240 * H, stageFollowUp: late }), on, T0 + 241 * H);
assert.equal(!lateNext.send && lateNext.dueAt, T0 + 252 * H, 'step 2 waits its 12h gap after step 1');
// A customer reply landing within the 1-second tolerance still blocks the reminder.
assert.equal(nextFollowUp(thinking({ lastMessageAt: T0 + 12 * H, lastMessageDirection: 'inbound', stageFollowUp: sent1 }), on, T0 + 30 * H).send, false);
// A reply after the last reminder restarts from step 1.
const replied = nextFollowUp(thinking({ lastMessageAt: T0 + 30 * H, stageFollowUp: sent1 }), on, T0 + 43 * H);
assert.equal(replied.send && replied.step, 0);
assert.equal(nextFollowUp(thinking({ stageFollowUp: { ...sent1, lastSentAt: T0 + 12 * H, failures: 2 }, lastMessageAt: T0 + 12 * H }), on, T0 + 99 * H).send, false, 'two failed sends end it');
const finished = nextFollowUp(thinking({ lastMessageAt: T0 + 1440 * H, stageFollowUp: { anchorMs: T0, sent: 8, lastSentAt: T0 + 1440 * H, failures: 0, done: true } }), on, T0 + 2000 * H);
assert.equal(!finished.send && finished.dueAt, null);
assert.equal(dueAfterSend(T0, 7, T0 + 1440 * H, on), null);

// ── automation is never a moderator ──
assert.equal(classifyActor({ direction: 'outbound', sentBy: FOLLOW_UP_SENDER, automated: true }), 'system');
assert.equal(isHumanSender(FOLLOW_UP_SENDER, false), false);

// ── runner on a fake Firestore ──
type Doc = Record<string, unknown>;
function fakeDb(seed: Record<string, Doc>) {
  const store = new Map(Object.entries(seed));
  const reads: string[] = [];
  const ref = (path: string) => ({
    id: path.split('/')[1], path,
    get: async () => { reads.push(path); return { exists: store.has(path), data: () => store.get(path) }; },
    set: async (data: Doc, opts?: { merge?: boolean }) => { store.set(path, opts?.merge ? { ...store.get(path), ...data } : data); },
  });
  const docsOf = (c: string) => [...store.keys()].filter(k => k.startsWith(c + '/')).map(k => ({ id: k.split('/')[1], ref: ref(k), data: () => store.get(k)! }));
  const query = (c: string, filters: [string, string, unknown][] = [], lim = 1e9) => ({
    where: (f: string, op: string, v: unknown) => query(c, [...filters, [f, op, v]], lim),
    orderBy: () => query(c, filters, lim),
    limit: (n: number) => query(c, filters, n),
    get: async () => {
      reads.push('query:' + c);
      const docs = docsOf(c).filter(d => filters.every(([f, op, v]) => { const x = d.data()[f]; return op === '==' ? x === v : typeof x === 'number' && x <= (v as number); }))
        .sort((a, b) => Number(a.data()[DUE_FIELD] ?? 0) - Number(b.data()[DUE_FIELD] ?? 0)).slice(0, lim);
      return { empty: !docs.length, size: docs.length, docs };
    },
  });
  const db = {
    collection: (c: string) => ({ ...query(c), doc: (id: string) => ref(c + '/' + id) }),
    runTransaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ get: (r: ReturnType<typeof ref>) => r.get(), set: (r: ReturnType<typeof ref>, d: Doc, o?: { merge?: boolean }) => r.set(d, o) }),
  };
  return { db: db as unknown as Firestore, store, reads };
}
const CONV = 'gateway_conversations/s1__201001234567';
const seed = (brand: Doc, conv: Doc = {}) => ({
  'gateway_brands/cveeez': brand,
  'gateway_sessions/s1': { status: 'WORKING' },
  [CONV]: { ...thinking(), brandId: 'cveeez', channelNumberId: 's1', clientPhone: '+201001234567', clientName: 'منى علي', [DUE_FIELD]: 0, ...conv },
});
function deps(db: Firestore, over: Partial<RunDeps> = {}) {
  const sent: { session: string; address: string; text: string }[] = [];
  const saved: Doc[] = [];
  const d: RunDeps = {
    db, now: T0 + 13 * H, cairoHour: 13,
    claimSlot: async () => ({ allowed: true, reason: 'ok' }),
    sendText: async (session, address, text) => { sent.push({ session, address, text }); return 'wamid-1'; },
    saveOutbound: async o => { saved.push(o); },
    isNumberDown: e => String(e).includes('SCAN_QR'),
    ...over,
  };
  return { d, sent, saved };
}

async function main() {
  // Every brand OFF → the run reads the brands collection and nothing else.
  const off = fakeDb(seed({ followUp: DEFAULT_STAGE_FOLLOW_UP }));
  const r0 = await runStageFollowUps(deps(off.db).d);
  assert.equal(r0.sent, 0); assert.deepEqual(off.reads, ['query:gateway_brands']);
  // ON but outside its hours → same.
  const night = fakeDb(seed({ followUp: on }));
  assert.equal((await runStageFollowUps(deps(night.db, { cairoHour: 23 }).d)).sent, 0);
  assert.deepEqual(night.reads, ['query:gateway_brands']);

  // ON, due → exactly one reminder, saved as automation, progress + next due recorded.
  const live = fakeDb(seed({ followUp: on }));
  const a = deps(live.db);
  const r1 = await runStageFollowUps(a.d);
  assert.equal(r1.sent, 1);
  assert.deepEqual(a.sent[0], { session: 's1', address: '201001234567', text: renderFollowUpText(on.steps[0].text, 'منى') });
  assert.equal(a.saved[0].sentBy, FOLLOW_UP_SENDER); assert.equal(a.saved[0].automated, true);
  const after = live.store.get(CONV)!;
  assert.equal((after.stageFollowUp as { sent: number }).sent, 1);
  assert.ok(Number(after[DUE_FIELD]) >= T0 + 24 * H, 'next due is step 2');
  assert.equal(live.store.get('cron_locks/stage-follow-up')!.until, 0, 'lock released');
  // The same run again: nothing is due → no second send.
  const again = deps(live.db);
  assert.equal((await runStageFollowUps(again.d)).sent, 0); assert.equal(again.sent.length, 0);

  // Another run holds the lock → this one sends nothing.
  const locked = fakeDb({ ...seed({ followUp: on }), 'cron_locks/stage-follow-up': { until: T0 + 14 * H } });
  const l = deps(locked.db);
  assert.equal((await runStageFollowUps(l.d)).skipped.another_run_active, 1); assert.equal(l.sent.length, 0);

  // The number refused a slot → no send, thread stays due.
  const capped = fakeDb(seed({ followUp: on }));
  const c = deps(capped.db, { claimSlot: async () => ({ allowed: false, reason: 'number_min_gap' }) });
  await runStageFollowUps(c.d);
  assert.equal(c.sent.length, 0); assert.equal(capped.store.get(CONV)![DUE_FIELD], 0);

  // Number offline → skipped without touching the customer's failure count.
  const down = fakeDb(seed({ followUp: on }));
  await runStageFollowUps(deps(down.db, { sendText: async () => { throw new Error('session status SCAN_QR_CODE'); } }).d);
  assert.equal(down.store.get(CONV)!.stageFollowUp, undefined);
  // Customer-side failure twice → the sequence ends (due null).
  const blocked = fakeDb(seed({ followUp: on }));
  const fail = deps(blocked.db, { sendText: async () => { throw new Error('HTTP 500'); } });
  await runStageFollowUps(fail.d);
  assert.equal((blocked.store.get(CONV)!.stageFollowUp as { failures: number }).failures, 1);
  blocked.store.set(CONV, { ...blocked.store.get(CONV)!, [DUE_FIELD]: 0 });
  await runStageFollowUps(fail.d);
  assert.equal(blocked.store.get(CONV)![DUE_FIELD], null);

  // A send that went out but whose inbox mirror failed still records progress (no repeat next run).
  const mirror = fakeDb(seed({ followUp: on }));
  await runStageFollowUps(deps(mirror.db, { saveOutbound: async () => { throw new Error('firestore down'); } }).d);
  assert.equal((mirror.store.get(CONV)!.stageFollowUp as { sent: number }).sent, 1);

  // A number that used up its day postpones ALL its due threads in the same run (not one per run).
  const second = 'gateway_conversations/s1__201009998887';
  const cap = fakeDb({ ...seed({ followUp: on }), [second]: { ...thinking(), brandId: 'cveeez', channelNumberId: 's1', clientPhone: '+201009998887', [DUE_FIELD]: 0 } });
  await runStageFollowUps(deps(cap.db, { claimSlot: async () => ({ allowed: false, reason: 'daily_cap_reached_30/30' }) }).d);
  assert.equal(cap.store.get(CONV)![DUE_FIELD], T0 + 15 * H); assert.equal(cap.store.get(second)![DUE_FIELD], T0 + 15 * H);

  // A moderator «بيفكر» that never got a due time is queued by the daily sweep; the migration's sourceless one is not.
  const stray = fakeDb({ ...seed({ followUp: on }, { [DUE_FIELD]: undefined }), 'gateway_conversations/old': { ...thinking(), stageSource: undefined, brandId: 'cveeez' } });
  const st = deps(stray.db);
  const rs = await runStageFollowUps(st.d);
  assert.equal(rs.requeued, 1); assert.equal(st.sent.length, 1, 'requeued and sent in the same run');
  assert.equal(stray.store.get('gateway_conversations/old')![DUE_FIELD], undefined);
  assert.equal((await runStageFollowUps(deps(stray.db, { now: T0 + 13 * H + 10 * 60_000 }).d)).requeued, 0, 'once a day');

  // A run that outlived its lock cannot release the lock a newer run holds.
  const owned = fakeDb({ ...seed({ followUp: on }) });
  await runStageFollowUps(deps(owned.db, { saveOutbound: async () => { await owned.db.collection('cron_locks').doc('stage-follow-up').set({ until: T0 + 99 * H, token: 'newer-run' }); } }).d);
  assert.equal(owned.store.get('cron_locks/stage-follow-up')!.token, 'newer-run');
  assert.equal(owned.store.get('cron_locks/stage-follow-up')!.until, T0 + 99 * H);

  // Customer waiting → nothing sent, rechecked later.
  const wait = fakeDb(seed({ followUp: on }, { lastMessageDirection: 'inbound' }));
  const w = deps(wait.db);
  await runStageFollowUps(w.d);
  assert.equal(w.sent.length, 0); assert.equal(wait.store.get(CONV)![DUE_FIELD], T0 + 25 * H);
  console.log('✓ «بيفكر» follow-ups: ships OFF, legacy/sold/opted-out/waiting never reminded, spacing never bursts, one run at a time, failures end it, automation never counts as a moderator');
}
main().catch(e => { console.error(e); process.exit(1); });
