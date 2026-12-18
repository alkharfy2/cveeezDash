import assert from 'node:assert/strict';
import { decideEscalation, ESCALATION_ATTEMPT, type EscalationInput } from '../whatsapp/escalation-policy';
import { decideAiTakeover, isAiNightWindow } from '../whatsapp/ai-policy';
import { businessHour } from '../tz';

let passed = 0;
function test(name: string, run: () => void) { run(); passed++; console.log(`  ✓ ${name}`); }

const MIN = 60_000;
const ctx = { nowMs: Date.UTC(2026, 0, 15, 10, 0), escalationMs: 10 * MIN, notifyEveryMs: 30 * MIN };
const fresh: EscalationInput = { locked: false, humanReplied: false };

// ── Escalation decision (owner decision ج5: move to a colleague, never take a replied/locked thread) ──
test('a conversation the AI holds is never escalated', () => {
  assert.deepEqual(decideEscalation({ ...fresh, assignedToAi: true }, ctx), { kind: 'skip', reason: 'with_ai' });
});

test('a never-answered conversation moves to another moderator on the first miss', () => {
  assert.deepEqual(decideEscalation(fresh, ctx), { kind: 'transfer' });
});

test('after one move it waits a full escalation period before the AI-or-management step', () => {
  const moved = { ...fresh, escalationAttempts: ESCALATION_ATTEMPT.TRANSFERRED, lastEscalationAtMs: ctx.nowMs - 4 * MIN };
  assert.deepEqual(decideEscalation(moved, ctx), { kind: 'skip', reason: 'throttled' });
  assert.deepEqual(
    decideEscalation({ ...moved, lastEscalationAtMs: ctx.nowMs - 10 * MIN }, ctx),
    { kind: 'ai_or_alert' },
  );
});

test('answered once (new field OR legacy lastHumanReplyAt) means no automatic move — only reminders', () => {
  const replied = { ...fresh, humanReplied: true };
  assert.deepEqual(decideEscalation(replied, ctx), { kind: 'notify' });
  assert.deepEqual(
    decideEscalation({ ...replied, escalationNotifiedAtMs: ctx.nowMs - 5 * MIN }, ctx),
    { kind: 'skip', reason: 'throttled' },
  );
});

test('a locked buyer stays with the seller who sold — reminders only', () => {
  assert.deepEqual(decideEscalation({ ...fresh, locked: true }, ctx), { kind: 'notify' });
});

test('after the AI/management step nothing moves again; reminders every 30 min', () => {
  const done = { ...fresh, escalationAttempts: ESCALATION_ATTEMPT.DONE, escalationNotifiedAtMs: ctx.nowMs - 31 * MIN };
  assert.deepEqual(decideEscalation(done, ctx), { kind: 'notify' });
});

// ── AI takeover policy (owner decisions ق8 + ج6: 00:00–09:00 Cairo, and only with nobody active) ──
// January = no DST, Cairo is UTC+2.
const cairo = (h: number, m = 0) => Date.UTC(2026, 0, 15, h - 2, m);

test('businessHour reads the Cairo wall clock', () => {
  assert.equal(businessHour(cairo(0, 30)), 0);
  assert.equal(businessHour(cairo(8, 59)), 8);
  assert.equal(businessHour(cairo(9, 0)), 9);
  assert.equal(businessHour(cairo(23, 59)), 23);
});

test('the AI window is [00:00, 09:00) Cairo', () => {
  assert.equal(isAiNightWindow(cairo(0, 0)), true);
  assert.equal(isAiNightWindow(cairo(8, 59)), true);
  assert.equal(isAiNightWindow(cairo(9, 0)), false);
  assert.equal(isAiNightWindow(cairo(17, 0)), false);
  assert.equal(isAiNightWindow(cairo(23, 59)), false);
});

test('daytime by default: the AI stays out, even with nobody online', () => {
  assert.deepEqual(
    decideAiTakeover({ lineId: 'cveeez', nowMs: cairo(13), aiEnabled: true, humanActive: false }),
    { ok: false, reason: 'outside_ai_window' },
  );
});

test('Sanad CV handoff lifts only the time window', () => {
  const day = { lineId: 'cveeez', nowMs: cairo(16), anyHour: true, aiEnabled: true, humanActive: false } as const;
  assert.equal(decideAiTakeover(day).ok, true);
  assert.deepEqual(decideAiTakeover({ ...day, aiEnabled: false }), { ok: false, reason: 'ai_disabled' });
  assert.deepEqual(decideAiTakeover({ ...day, humanActive: true }), { ok: false, reason: 'human_active' });
  assert.deepEqual(decideAiTakeover({ ...day, lineId: 'promptmaster' }), { ok: false, reason: 'line_suggestion_only' });
  assert.deepEqual(decideAiTakeover({ ...day, anyHour: false }), { ok: false, reason: 'outside_ai_window' });
});

test('night with a moderator active: the AI stays out', () => {
  assert.deepEqual(
    decideAiTakeover({ lineId: 'cveeez', nowMs: cairo(2), aiEnabled: true, humanActive: true }),
    { ok: false, reason: 'human_active' },
  );
});

test('night, nobody active, AI enabled: the AI may take over', () => {
  assert.deepEqual(
    decideAiTakeover({ lineId: 'cveeez', nowMs: cairo(2), aiEnabled: true, humanActive: false }),
    { ok: true, reason: 'night_no_human' },
  );
});

test('a disabled AI and the suggestion-only PromptMaster line never own a conversation', () => {
  assert.equal(decideAiTakeover({ lineId: 'cveeez', nowMs: cairo(2), aiEnabled: false, humanActive: false }).ok, false);
  assert.deepEqual(
    decideAiTakeover({ lineId: 'promptmaster', nowMs: cairo(2), aiEnabled: true, humanActive: false }),
    { ok: false, reason: 'line_suggestion_only' },
  );
});

console.log(`\n${passed} passed`);
