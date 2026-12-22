import './sanad-test-guard';
import assert from 'node:assert/strict';
import {
  decideSendSlot, dayKey, type DayDocData, type GatewaySendKind, type HealthDocData, type SendSlotParams,
} from '../gateway/gateway-autosend';

const NOW = Date.parse('2026-11-22T21:59:00Z'); // 23:59 Cairo, before the day rolls over
const KINDS: GatewaySendKind[] = ['ai', 'campaign', 'followup', 'sanad_proactive', 'sanad_reply'];
const automated = KINDS.filter(k => k !== 'sanad_reply');
const base: SendSlotParams = { session: 'test.number', kind: 'ai', dailyCap: 80, minGapMs: 0 };
let passed = 0;
function test(name: string, fn: () => void) {
  fn(); passed++; console.log(`  ✓ ${name}`);
}
function decide(day: DayDocData = {}, params: Partial<SendSlotParams> = {}, health: HealthDocData = {}, nowMs = NOW) {
  return decideSendSlot({ day, health }, { ...base, ...params }, nowMs);
}
function denied(reason: string, day: DayDocData = {}, params: Partial<SendSlotParams> = {}, health: HealthDocData = {}) {
  assert.deepEqual(decide(day, params, health), { allowed: false, reason, patch: null });
}

test('missing session fails closed', () => denied('no_session', {}, { session: '' }));
for (const kind of KINDS) {
  test(`${kind}: health halt takes priority over caps, pacing and cooldown`, () => {
    denied('number_halted_after_failures', {
      count: 80, sanad_replyCount: 300, sanad_proactiveCount: 30,
      lastSendAt: NOW, lastByConversation: { chat: NOW },
    }, { kind, minGapMs: 1000, conversationId: 'chat', conversationCooldownMs: 45_000 }, { haltedUntilMs: NOW + 1 });
  });
  test(`${kind}: legacy halt remains effective`, () => {
    denied('number_halted_after_failures', { haltedUntil: { toMillis: () => NOW + 1 } }, { kind }, { haltedUntilMs: NOW - 1 });
  });
}
test('later health halt wins over expired legacy halt', () => {
  denied('number_halted_after_failures', { haltedUntil: { toMillis: () => NOW - 1 } }, {}, { haltedUntilMs: NOW + 1 });
});
test('halt expires at the exact boundary, even with a nonzero failure streak', () => {
  assert.equal(decide({ haltedUntil: { toMillis: () => NOW } }, {}, { haltedUntilMs: NOW, consecutiveFailures: 10 }).allowed, true);
});
for (const kind of automated) {
  test(`${kind}: shared cap uses total count and precedes pacing`, () => {
    denied('daily_cap_reached_10/10', { count: 10, lastSendAt: NOW }, { kind, dailyCap: 10, minGapMs: 1000 });
    assert.equal(decide({ count: 9 }, { kind, dailyCap: 10 }).patch?.count, 10);
  });
  test(`${kind}: shared cap cannot exceed 80`, () => {
    denied('daily_cap_reached_80/80', { count: 80 }, { kind, dailyCap: 1000 });
  });
}
test('mixed AI, campaign, follow-up and proactive claims share the total', () => {
  let day: DayDocData = {};
  for (const kind of automated) {
    const decision = decide(day, { kind, dailyCap: 4 });
    assert.equal(decision.allowed, true);
    assert.ok(decision.patch); day = { ...day, ...decision.patch };
  }
  assert.equal(day.count, 4);
  for (const kind of automated) denied('daily_cap_reached_4/4', day, { kind, dailyCap: 4 });
});
test('Sanad reply neither reads nor writes total count or proactive count', () => {
  const day: DayDocData = { sanad_replyCount: 2, sanad_proactiveCount: 80 };
  Object.defineProperty(day, 'count', { get() { throw new Error('reply must never read count'); } });
  const decision = decide(day, { kind: 'sanad_reply', dailyCap: 5 });
  assert.equal(decision.allowed, true);
  assert.deepEqual(decision.patch, { session: base.session, sanad_replyCount: 3, lastSendAt: NOW, updatedAt: NOW });
  assert.equal(Object.hasOwn(decision.patch!, 'count'), false);
});
test('default reply throttle respects requested cap and maximum 300, before pacing', () => {
  denied('sanad_reply_cap_reached_5/5', { sanad_replyCount: 5, lastSendAt: NOW }, { kind: 'sanad_reply', dailyCap: 5, minGapMs: 1000 });
  denied('sanad_reply_cap_reached_300/300', { sanad_replyCount: 300 }, { kind: 'sanad_reply', dailyCap: 1000 });
  assert.equal(decide({ count: 80, sanad_replyCount: 299 }, { kind: 'sanad_reply', dailyCap: 1000 }).patch?.sanad_replyCount, 300);
});
test('line 99 counts replies without a daily ceiling, keeping pacing, disable and health gates', () => {
  const args = { session: 'gw_cveeez_9b887060', kind: 'sanad_reply', dailyCap: Infinity } as const;
  for (const n of [300, 599, 600, 601, 100_000]) {
    assert.equal(decide({ sanad_replyCount: n }, args).patch?.sanad_replyCount, n + 1);
  }
  assert.equal(decide({ sanad_replyCount: 600 }, { ...args, dailyCap: 600 }).patch?.sanad_replyCount, 601);
  denied('sanad_reply_cap_reached_300/300', { sanad_replyCount: 300 }, { ...args, session: '99' });
  denied('sanad_reply_cap_reached_0/0', {}, { ...args, dailyCap: 0 });
  denied('number_min_gap', { sanad_replyCount: 300, lastSendAt: NOW }, { ...args, minGapMs: 4000 });
  denied('number_halted_after_failures', { sanad_replyCount: 300 }, args, { haltedUntilMs: NOW + 1 });
  for (const kind of automated) denied('daily_cap_reached_80/80', { count: 80 }, { ...args, kind });
});
test('automated sends ignore an exhausted reply throttle', () => {
  for (const kind of automated) assert.equal(decide({ sanad_replyCount: 300 }, { kind }).allowed, true);
});
test('proactive sub-cap defaults to 30 and respects smaller and maximum caps', () => {
  denied('sanad_subcap_reached_30/30', { sanad_proactiveCount: 30 }, { kind: 'sanad_proactive' });
  denied('sanad_subcap_reached_3/3', { count: 3, sanad_proactiveCount: 3 }, { kind: 'sanad_proactive', subCap: 3 });
  denied('sanad_subcap_reached_80/80', { sanad_proactiveCount: 80 }, { kind: 'sanad_proactive', subCap: 1000 });
  assert.equal(decide({ count: 2, sanad_proactiveCount: 2 }, { kind: 'sanad_proactive', subCap: 3 }).patch?.sanad_proactiveCount, 3);
});
test('total cap precedes sub-cap; sub-cap precedes pacing', () => {
  denied('daily_cap_reached_80/80', { count: 80, sanad_proactiveCount: 30 }, { kind: 'sanad_proactive' });
  denied('sanad_subcap_reached_30/30', { sanad_proactiveCount: 30, lastSendAt: NOW }, { kind: 'sanad_proactive', minGapMs: 1000 });
});
test('zero caps allow no claims', () => {
  denied('daily_cap_reached_0/0', {}, { dailyCap: 0 });
  denied('sanad_subcap_reached_0/0', {}, { kind: 'sanad_proactive', subCap: 0 });
  denied('sanad_reply_cap_reached_0/0', {}, { kind: 'sanad_reply', dailyCap: 0 });
});
for (const previousKind of KINDS) {
  test(`${previousKind}: allowed claim paces every subsequent kind`, () => {
    const first = decide({}, { kind: previousKind });
    assert.ok(first.patch);
    for (const kind of KINDS) {
      denied('number_min_gap', first.patch, { kind, minGapMs: 1000 });
      assert.equal(decide(first.patch, { kind, minGapMs: 1000 }, {}, NOW + 1000).allowed, true);
    }
  });
}
test('AI with minGap 0 is never denied by number pacing, including a future timestamp', () => {
  for (const lastSendAt of [NOW - 1, NOW, NOW + 1]) {
    assert.equal(decide({ lastSendAt }, { kind: 'ai', minGapMs: 0 }).allowed, true);
  }
});
test('pacing handles absent timestamps and timestamp zero', () => {
  assert.equal(decide({}, { minGapMs: 1000 }).allowed, true);
  assert.equal(decide({ lastSendAt: 0 }, { minGapMs: 1000 }, {}, 1).reason, 'number_min_gap');
});
test('number pacing precedes conversation cooldown', () => {
  denied('number_min_gap', { lastSendAt: NOW, lastByConversation: { chat: NOW } }, {
    minGapMs: 1000, conversationId: 'chat', conversationCooldownMs: 45_000,
  });
});
for (const kind of KINDS) {
  test(`${kind}: conversation cooldown, independent chats and exact expiry`, () => {
    const params = { kind, conversationId: 'chat.with.dots', conversationCooldownMs: 45_000 };
    const day = { lastByConversation: { 'chat.with.dots': NOW - 44_999 } };
    denied('conversation_cooldown', day, params);
    assert.equal(decide(day, params, {}, NOW + 1).allowed, true);
    assert.equal(decide(day, { ...params, conversationId: 'other' }).allowed, true);
  });
  test(`${kind}: patch contains only its counters, timestamps and nested conversation map`, () => {
    const day: DayDocData = { count: 10, [`${kind}Count`]: 2, lastByConversation: { other: NOW - 1 } };
    const before = structuredClone(day);
    const decision = decide(day, { kind, conversationId: 'chat.with.dots', conversationCooldownMs: 45_000 });
    assert.deepEqual(decision.patch, {
      session: base.session, ...(kind === 'sanad_reply' ? {} : { count: 11 }),
      [`${kind}Count`]: 3, lastSendAt: NOW, updatedAt: NOW,
      lastByConversation: { 'chat.with.dots': NOW },
    });
    assert.deepEqual(day, before, 'decision does not mutate the state');
    assert.equal(Object.keys(decision.patch!).some(k => k.startsWith('lastByConversation.')), false);
  });
}
test('cooldown is optional and requires both parameters', () => {
  const day = { lastByConversation: { chat: NOW } };
  assert.equal(decide(day, { conversationId: 'chat' }).allowed, true);
  assert.equal(decide(day, { conversationCooldownMs: 45_000 }).allowed, true);
  assert.equal(decide(day, { conversationId: 'chat' }).patch?.lastByConversation, undefined);
  assert.equal(decide(day, { conversationId: 'chat', conversationCooldownMs: 0 }).allowed, true);
  assert.equal(decide({ lastByConversation: { chat: 0 } }, { conversationId: 'chat', conversationCooldownMs: 100 }, {}, 1).reason, 'conversation_cooldown');
});
test('decision errors fail closed with no patch', () => {
  denied('limit_check_error', { haltedUntil: { toMillis() { throw new Error('bad legacy value'); } } });
});
test('Cairo day changes at midnight using fixed instants', () => {
  assert.equal(dayKey(new Date(NOW)), '2026-11-22');
  assert.equal(dayKey(new Date(NOW + 120_000)), '2026-11-23');
});
console.log(`\n${passed} passed, 0 failed\n`);
