import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_STAGE_FOLLOW_UP, normalizeStageFollowUp, nextFollowUp, dueAfterSend, renderFollowUpText, inSendingHours, stageFollowUpSchema, composeFollowUpMessage, type FollowUpStep } from '../whatsapp/stage-follow-up';
import { runStageFollowUps, FOLLOW_UP_SENDER, DUE_FIELD, type RunDeps } from '../whatsapp/stage-follow-up-run';
import { brandOfferSchema } from '../brands/knowledge';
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

// Legacy defaults preserve custom copy and validate attachment requirements.
const legacy = normalizeStageFollowUp({ ...on, onReply: undefined, steps: [{ afterHours: 2, text: 'نص قديم مخصص' }] });
assert.equal(legacy.steps[0].text, 'نص قديم مخصص'); assert.equal(legacy.steps[0].attach, 'none'); assert.equal(legacy.steps[0].pick, 'random'); assert.equal(legacy.onReply, 'restart');
const parseStep = (step: unknown) => stageFollowUpSchema.safeParse({ ...on, steps: [step] });
for (const step of [{ afterHours: 2 }, { afterHours: 2, text: 'نص', attach: 'folder' }, { afterHours: 2, attach: 'offer' }, { afterHours: 2, text: 'نص', extra: 1 }, { afterHours: 2, text: 'نص', folderId: '../bad' }, { afterHours: 2, attach: 'offer', offerId: 'BAD' }]) assert.equal(parseStep(step).success, false);
assert.equal(parseStep({ afterHours: 2, attach: 'offer', offerId: 'abcd1234' }).success, true);
assert.equal(parseStep({ afterHours: 2, text: 'x'.repeat(1001) }).success, false);
const stopped = nextFollowUp(thinking({ lastMessageAt: T0 + 30 * H, lastInboundAt: T0 + 29 * H, lastMessageDirection: 'inbound', stageFollowUp: sent1 }), { ...on, onReply: 'stop' }, T0 + 43 * H);
assert.equal(!stopped.send && stopped.reason, 'customer_replied'); assert.equal(!stopped.send && stopped.state?.done, true); assert.equal(!stopped.send && stopped.dueAt, null);
assert.equal((r => !r.send && r.reason)(nextFollowUp(thinking({ lastMessageAt: T0 + 30 * H, lastInboundAt: T0 + 29 * H, lastMessageDirection: 'inbound', stageFollowUp: sent1 }), on, T0 + 43 * H)), 'customer_waiting');
assert.equal((r => !r.send && r.reason)(nextFollowUp(thinking({ lastMessageAt: T0 + 30 * H, lastInboundAt: T0 + 11 * H, stageFollowUp: sent1 }), { ...on, onReply: 'stop' }, T0 + 43 * H)), false, 'moderator messages still restart');
assert.equal((r => !r.send && r.reason)(nextFollowUp(thinking({ lastMessageAt: T0 + 30 * H, lastInboundAt: sent1.lastSentAt - 5_000, stageFollowUp: sent1 }), { ...on, onReply: 'stop' }, T0 + 43 * H)), 'customer_replied', 'a reply that landed while the reminder was in flight stops it');
const longSend = { ...sent1, sendStartedAt: sent1.lastSentAt - 90_000 };
assert.equal((r => !r.send && r.reason)(nextFollowUp(thinking({ lastMessageAt: longSend.lastSentAt, lastInboundAt: longSend.sendStartedAt + 40_000, stageFollowUp: longSend }), { ...on, onReply: 'stop' }, T0 + 43 * H)), 'customer_replied', 'a long send uses its actual start, not the legacy 30-second window');
assert.equal((r => r.send && r.state.sendStartedAt)(nextFollowUp(thinking({ lastMessageAt: longSend.lastSentAt, stageFollowUp: longSend }), on, T0 + 43 * H)), longSend.sendStartedAt, 'state reader preserves send start');
for (const flag of [{ aiPaused: true }, { escalated: true }]) { const d = nextFollowUp(thinking({ ...flag, stageFollowUp: sent1 }), on, T0 + 43 * H); assert.equal(!d.send && d.reason, 'paused_or_escalated'); assert.equal(!d.send && d.dueAt, T0 + 49 * H, 'rechecked later, not dropped'); }
const offer = brandOfferSchema.parse({ id: 'abcd1234', title: 'عرض', text: 'خصم ليك يا {الاسم}' });
const image = { url: 'https://example.com/new.png', fileName: 'new.png', mimeType: 'image/png' };
const older = { ...image, url: 'https://example.com/old.png' };
const baseStep: FollowUpStep = { afterHours: 1, text: 'أهلا {الاسم}', attach: 'none', pick: 'random' };
const ctx = { clientName: 'منى علي', nowMs: T0, offers: [offer], folderImages: [image, older] };
assert.deepEqual(composeFollowUpMessage(baseStep, ctx), { kind: 'text', text: 'أهلا منى' });
assert.deepEqual(composeFollowUpMessage({ ...baseStep, attach: 'folder', pick: 'latest' }, ctx), { kind: 'image', text: 'أهلا منى', imageUrl: image.url, fileName: image.fileName, mimeType: image.mimeType });
assert.equal((m => m.kind === 'image' && m.imageUrl)(composeFollowUpMessage({ ...baseStep, attach: 'folder' }, { ...ctx, random: () => 0.9 })), older.url);
assert.deepEqual(composeFollowUpMessage({ ...baseStep, attach: 'folder' }, { ...ctx, folderImages: [] }), { kind: 'text', text: 'أهلا منى', note: 'folder_empty' });
const offerStep: FollowUpStep = { ...baseStep, attach: 'offer', offerId: offer.id };
assert.deepEqual(composeFollowUpMessage(offerStep, ctx), { kind: 'text', text: 'أهلا منى\n\nخصم ليك يا منى' });
assert.deepEqual(composeFollowUpMessage({ ...offerStep, text: '' }, { ...ctx, offers: [{ ...offer, imageUrl: 'https://example.com/offer.webp?q=1' }] }), { kind: 'image', text: 'خصم ليك يا منى', imageUrl: 'https://example.com/offer.webp?q=1', fileName: 'offer.webp', mimeType: 'image/webp' });
for (const offers of [[], [{ ...offer, active: false }], [{ ...offer, archived: true }], [{ ...offer, validUntil: '2020-01-01' }]]) {
  assert.deepEqual(composeFollowUpMessage(offerStep, { ...ctx, offers }), { kind: 'text', text: 'أهلا منى', note: 'offer_not_live' });
  assert.deepEqual(composeFollowUpMessage({ ...offerStep, text: '' }, { ...ctx, offers }), { kind: 'skip', reason: 'offer_not_live' });
}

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
  const realNow = Date.now; Date.now = () => T0 + 13 * H;
  try {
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
  assert.equal((after.stageFollowUp as { sendStartedAt: number }).sendStartedAt, a.d.now);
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

  const moved = fakeDb({ ...seed({ followUp: on }), 'gateway_sessions/s1': { status: 'WORKING', brandId: 'other-brand' } });
  let movedSlots = 0;
  const mv = deps(moved.db, { claimSlot: async () => { movedSlots++; return { allowed: true, reason: 'ok' }; } });
  assert.equal((await runStageFollowUps(mv.d)).skipped.number_moved_brand, 1); assert.equal(mv.sent.length, 0); assert.equal(movedSlots, 0); assert.equal(moved.store.get(CONV)![DUE_FIELD], null);

  // The opt-out lands while the attachment is loading, after the scan snapshot.
  const opted = fakeDb(seed({ followUp: { ...on, steps: [offerStep] } }));
  let optedSlots = 0;
  const opt = deps(opted.db, { loadOffers: async () => { opted.store.set(CONV, { ...opted.store.get(CONV)!, optedOut: true }); return [offer]; }, claimSlot: async () => { optedSlots++; return { allowed: true, reason: 'ok' }; } });
  assert.equal((await runStageFollowUps(opt.d)).skipped.changed_before_send_opted_out, 1); assert.equal(opt.sent.length, 0); assert.equal(optedSlots, 0); assert.equal(opted.store.get(CONV)![DUE_FIELD], null);

  // X6: consent/ownership changes during the number-slot claim win at the existing final read.
  // Stage 5a: an opt-out or a Sanad stop is a shared suppression, rechecked a day later; Sanad ownership ends the sequence.
  for (const patch of [{ optedOut: true }, { sanad: { stopRequestedAtMs: T0 + 13 * H } }, { sanad: { stopRequestedAtMs: 0 } }, { sanad: { owner: 'sanad' } }]) {
    const owned = (patch as { sanad?: { owner?: string } }).sanad?.owner === 'sanad';
    const raceDb = fakeDb(seed({ followUp: on }));
    const race = deps(raceDb.db, { claimSlot: async () => {
      raceDb.store.set(CONV, { ...raceDb.store.get(CONV)!, ...patch }); return { allowed: true, reason: 'ok' };
    } });
    const result = await runStageFollowUps(race.d);
    assert.equal(result.sent, 0); assert.equal(race.sent.length, 0); assert.equal(race.saved.length, 0);
    assert.equal(result.skipped[owned ? 'sanad' : 'opted_out'], 1);
    assert.equal(raceDb.store.get(CONV)![DUE_FIELD], owned ? null : race.d.now + 24 * H);
    // Two thread reads plus the two shared-suppression lookups stage 5a added; pinned so the count cannot grow.
    assert.ok(raceDb.reads.filter(path => path === CONV).length <= 4, 'no reads beyond the existing four');
  }

  // Number offline → skipped without touching the customer's failure count.
  const down = fakeDb(seed({ followUp: on }));
  await runStageFollowUps(deps(down.db, { sendText: async () => { throw new Error('session status SCAN_QR_CODE'); } }).d);
  assert.equal(down.store.get(CONV)!.stageFollowUp, undefined);
  // Customer-side failure twice → the sequence ends (due null).
  const blocked = fakeDb(seed({ followUp: on }));
  const fail = deps(blocked.db, { sendText: async () => { throw new Error('/api/sendText failed: HTTP 500'); } });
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
  const imageConfig = { ...on, steps: [{ ...baseStep, attach: 'folder' as const, folderId: 'photos' }] };
  // The image-refusal text fallback has the same final check, also without an extra read.
  for (const patch of [{ optedOut: true }, { sanad: { stopRequestedAtMs: T0 + 13 * H } }]) {
    const raceDb = fakeDb(seed({ followUp: imageConfig })); let images = 0;
    const race = deps(raceDb.db, { loadFolderImages: async () => [image], sendImage: async () => {
      images++; raceDb.store.set(CONV, { ...raceDb.store.get(CONV)!, ...patch });
      throw new Error('/api/sendImage failed: HTTP 500');
    } });
    const result = await runStageFollowUps(race.d);
    assert.equal(images, 1); assert.equal(result.sent, 0); assert.equal(race.sent.length, 0); assert.equal(race.saved.length, 0);
    assert.equal(result.skipped.opted_out, 1); // both are shared suppressions since stage 5a
    assert.ok(raceDb.reads.filter(path => path === CONV).length <= 6);
  }
  const photoDb = fakeDb(seed({ followUp: imageConfig }));
  const imageCalls: unknown[][] = [];
  const photo = deps(photoDb.db, { loadFolderImages: async () => [image], sendImage: async (...args) => { imageCalls.push(args); return 'image-id'; } });
  assert.equal((await runStageFollowUps(photo.d)).sent, 1); assert.equal(photo.sent.length, 0); assert.equal(imageCalls.length, 1);
  assert.deepEqual(imageCalls[0].slice(0, 6), ['s1', '201001234567', image.url, image.fileName, image.mimeType, 'أهلا منى']);
  assert.equal(typeof imageCalls[0][6], 'function', 'the suppression guard runs right before the send');
  for (const [key, value] of Object.entries({ mediaType: 'image', mediaUrl: image.url, caption: 'أهلا منى', text: 'أهلا منى', fileName: image.fileName, mimeType: image.mimeType })) assert.equal(photo.saved[0][key], value);
  let attempts = 0;
  const fallbackDb = fakeDb(seed({ followUp: imageConfig }));
  const fallback = deps(fallbackDb.db, { loadFolderImages: async () => [image], sendImage: async () => { attempts++; throw new Error('/api/sendImage failed: HTTP 500 — getter id'); } });
  await runStageFollowUps(fallback.d); assert.equal(attempts, 1); assert.equal(fallback.sent.length, 1); assert.equal(fallback.saved[0].mediaType, undefined);
  // A timeout may have delivered the image: advance without a mirror or a duplicate next run.
  const timeoutDb = fakeDb(seed({ followUp: imageConfig }));
  let timeoutAttempts = 0, failedCalls = 0;
  const timedOut = deps(timeoutDb.db, { loadFolderImages: async () => [image], sendImage: async () => { timeoutAttempts++; throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }); }, onFailed: async () => { failedCalls++; } });
  const ambiguous = await runStageFollowUps(timedOut.d);
  assert.equal(ambiguous.failed, 0); assert.equal(ambiguous.sent, 0); assert.equal(ambiguous.skipped.send_ambiguous, 1); assert.equal(failedCalls, 1);
  assert.equal(timedOut.sent.length, 0); assert.equal(timedOut.saved.length, 0);
  assert.deepEqual(timeoutDb.store.get(CONV)!.stageFollowUp, { anchorMs: T0, sent: 1, lastSentAt: timedOut.d.now + 2 * 60_000, sendStartedAt: timedOut.d.now, failures: 0, done: true });
  await runStageFollowUps(timedOut.d); assert.equal(timeoutAttempts, 1); assert.equal(timedOut.saved.length, 0);
  // WAHA delivered 35 s after we gave up: its echo must not read as a moderator message and restart at step 1.
  const echoed: Record<string, unknown> = { ...timeoutDb.store.get(CONV)!, lastMessageAt: { seconds: (timedOut.d.now + 35_000) / 1000 } };
  const twoSteps = { ...on, steps: [on.steps[0], { ...on.steps[0], afterHours: on.steps[0].afterHours + 24 }] };
  const afterEcho = nextFollowUp({ ...echoed, stageFollowUp: { ...(echoed.stageFollowUp as object), done: false } } as never, twoSteps, timedOut.d.now + 60_000);
  assert.equal(!afterEcho.send && afterEcho.state?.sent, 1, 'late echo keeps progress');
  for (const error of [new Error('connect ECONNREFUSED'), Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), new Error('WAHA_BASE_URL / WAHA_API_KEY not configured')]) {
    const refusedDb = fakeDb(seed({ followUp: imageConfig })); let refusedAttempts = 0;
    const refused = deps(refusedDb.db, { loadFolderImages: async () => [image], sendImage: async () => { refusedAttempts++; throw error; } });
    assert.equal((await runStageFollowUps(refused.d)).failed, 1); assert.equal(refusedDb.store.get(CONV)![DUE_FIELD], refused.d.now + H);
    assert.equal((refusedDb.store.get(CONV)!.stageFollowUp as { failures: number }).failures, 1); assert.equal(refused.sent.length, 0); assert.equal(refused.saved.length, 0);
    await runStageFollowUps(refused.d); assert.equal(refusedAttempts, 1, 'wait for retry time');
    refused.d.now += H; Date.now = () => refused.d.now;
    assert.equal((await runStageFollowUps(refused.d)).failed, 1); assert.equal(refusedAttempts, 2, 'definite non-delivery retries later');
    Date.now = () => T0 + 13 * H;
  }
  const imageDown = fakeDb(seed({ followUp: imageConfig }));
  const downPhoto = deps(imageDown.db, { loadFolderImages: async () => [image], sendImage: async () => { throw new Error('SCAN_QR'); } });
  await runStageFollowUps(downPhoto.d); assert.equal(downPhoto.sent.length, 0); assert.equal(imageDown.store.get(CONV)!.stageFollowUp, undefined);
  const bothFailDb = fakeDb(seed({ followUp: imageConfig }));
  let textFailures = 0;
  const bothFail = deps(bothFailDb.db, { loadFolderImages: async () => [image], sendImage: async () => { throw new Error('/api/sendImage failed: HTTP 500'); }, sendText: async () => { textFailures++; throw new Error('/api/sendText failed: HTTP 500'); } });
  assert.equal((await runStageFollowUps(bothFail.d)).failed, 1); assert.equal(textFailures, 1);
  assert.equal((bothFailDb.store.get(CONV)!.stageFollowUp as { failures: number }).failures, 1);
  const noImageDb = fakeDb(seed({ followUp: imageConfig }));
  const noImage = deps(noImageDb.db, { loadFolderImages: async () => [image] });
  assert.equal((await runStageFollowUps(noImage.d)).sent, 1); assert.equal(noImage.sent.length, 1);
  const two = 'gateway_conversations/second';
  const skipConfig = { ...on, steps: [{ ...offerStep, text: '' }, { ...baseStep, afterHours: 2 }] };
  const skipDb = fakeDb({ ...seed({ followUp: skipConfig }), [two]: { ...thinking(), brandId: 'cveeez', channelNumberId: 's1', clientPhone: '+201009998887', [DUE_FIELD]: 0 } });
  let slots = 0, loads = 0;
  const sk = deps(skipDb.db, { claimSlot: async () => { slots++; return { allowed: true, reason: 'ok' }; }, loadOffers: async () => { loads++; return []; } });
  const skipResult = await runStageFollowUps(sk.d); assert.equal(slots, 0); assert.equal(loads, 1); assert.equal(skipResult.skipped.step_skipped_offer_not_live, 2);
  assert.equal((skipDb.store.get(CONV)!.stageFollowUp as { sent: number }).sent, 1);
  assert.equal((skipDb.store.get(CONV)!.stageFollowUp as { lastSentAt: number }).lastSentAt, sk.d.now);
  assert.equal(skipDb.store.get(CONV)![DUE_FIELD], sk.d.now + H);
  const afterSkip = nextFollowUp(skipDb.store.get(CONV)!, skipConfig, sk.d.now + H);
  assert.equal(afterSkip.send && afterSkip.step, 1);
  const shared = fakeDb({ ...seed({ followUp: { ...on, steps: [offerStep] } }), [two]: { ...thinking(), brandId: 'cveeez', channelNumberId: 's2', clientPhone: '+201009998887', [DUE_FIELD]: 0 }, 'gateway_sessions/s2': { status: 'WORKING' } });
  loads = 0;
  const sh = deps(shared.db, { loadOffers: async () => { loads++; return [offer]; } });
  assert.equal((await runStageFollowUps(sh.d)).sent, 2); assert.equal(loads, 1);
  const finalSkipDb = fakeDb(seed({ followUp: { ...on, steps: [{ ...offerStep, text: '' }] } }));
  await runStageFollowUps(deps(finalSkipDb.db).d);
  assert.equal(finalSkipDb.store.get(CONV)![DUE_FIELD], null); assert.equal((finalSkipDb.store.get(CONV)!.stageFollowUp as { done: boolean }).done, true);
  const folderShared = fakeDb({ ...seed({ followUp: imageConfig }), [two]: { ...thinking(), brandId: 'cveeez', channelNumberId: 's2', clientPhone: '+201009998887', [DUE_FIELD]: 0 }, 'gateway_sessions/s2': { status: 'WORKING' } });
  let folderLoads = 0;
  await runStageFollowUps(deps(folderShared.db, { loadFolderImages: async () => { folderLoads++; return [image]; } }).d);
  assert.equal(folderLoads, 1);
  console.log('✓ «بيفكر» follow-ups: ships OFF, legacy/sold/opted-out/waiting never reminded, spacing never bursts, one run at a time, failures end it, automation never counts as a moderator');
  } finally { Date.now = realNow; }
}
main().catch(e => { console.error(e); process.exit(1); });
