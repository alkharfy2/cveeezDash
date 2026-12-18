import assert from 'node:assert/strict';
import { canAiAutoReply, aiPolicyLine, conversationAiPermission, proactiveAiPermission, HUMAN_REPLY_COOLDOWN_MS, type AiReplyDependencies } from '../whatsapp/ai-policy-gate';

// «التصنيف» (owner, Oct-11): في محادثة silences the AI completely; any classification or a sale within 30 days
// silences the messages the AI starts by itself. Only a moderator's stage counts (migration values carry no source).
{
  const now = Date.UTC(2026, 9, 11);
  const mod = (stage: string) => ({ stageOverride: stage, stageSource: 'moderator' });
  assert.equal(conversationAiPermission(mod('in_conversation'), now).reason, 'moderator_in_conversation');
  assert.equal(conversationAiPermission({ stageOverride: 'in_conversation' }, now).allowed, true, 'derived/legacy stage does not silence');
  for (const stage of ['thinking', 'lost']) assert.equal(conversationAiPermission(mod(stage), now).allowed, true, stage + ': the AI may still answer a customer who writes');
  for (const stage of ['in_conversation', 'thinking', 'lost']) assert.equal(proactiveAiPermission(mod(stage), now).allowed, false);
  assert.equal(proactiveAiPermission({ stageOverride: 'thinking' }, now).allowed, true, 'the 245 migrated «thinking» threads keep their old behaviour');
  assert.equal(proactiveAiPermission({ ownerLocked: true, ownerLockedAt: now - 29 * 86_400_000 }, now).reason, 'bought_within_30_days');
  assert.equal(proactiveAiPermission({ ownerLocked: true, ownerLockedAt: now - 31 * 86_400_000 }, now).allowed, true);
  assert.equal(proactiveAiPermission({ tags: ['purchased'] }, now).allowed, false, 'a sale with no time fails closed');
  assert.equal(proactiveAiPermission({}, now).allowed, true);
  // A sale beats the earlier classification: the AI may serve a paying customer at night, and the 30 days still end.
  assert.equal(conversationAiPermission({ ...mod('in_conversation'), ownerLocked: true }, now).allowed, true);
  assert.equal(proactiveAiPermission({ ...mod('thinking'), ownerLocked: true, ownerLockedAt: now - 40 * 86_400_000 }, now).allowed, true);
  assert.equal(proactiveAiPermission({ ...mod('lost'), ownerLocked: true, ownerLockedAt: now - 40 * 86_400_000 }, now).allowed, false, 'a refund marked «خسران» stays silent');
}

let decision = { ok: true, reason: 'night_no_human' };
let calls = 0;
const deps: Partial<AiReplyDependencies> = {
  canAiTakeOver: async (lineId) => {
    calls++;
    return lineId === 'promptmaster' ? { ok: false, reason: 'line_suggestion_only' } : decision as Awaited<ReturnType<AiReplyDependencies['canAiTakeOver']>>;
  },
};
async function main() {
  const previousMode = process.env.AI_GATE_MODE;
  process.env.AI_GATE_MODE = 'enforce';
  const now = Date.now();
  assert.equal(aiPolicyLine({ brand: 'cveeez' }), 'cveeez');
  assert.equal(aiPolicyLine({ brand: 'promptmaster' }), 'promptmaster');
  assert.equal(aiPolicyLine({ brand: 'unmapped' }), null);
  assert.equal(conversationAiPermission({ aiPaused: true }, now).reason, 'ai_paused');
  assert.equal(conversationAiPermission({ optedOut: true }, now).reason, 'opted_out');
  for (const field of ['lastHumanReplyAt', 'episodeFirstHumanReplyAt']) {
    assert.equal(conversationAiPermission({ [field]: { toMillis: () => now - 1 } }, now).allowed, false);
    assert.equal(conversationAiPermission({ [field]: now - HUMAN_REPLY_COOLDOWN_MS }, now).allowed, true);
  }
  assert.equal((await canAiAutoReply({ brand: 'promptmaster', conversation: {}, nowMs: now }, deps)).allowed, false);
  assert.equal((await canAiAutoReply({ brand: 'unknown', conversation: {}, nowMs: now }, deps)).reason, 'brand_policy_unmapped');
  assert.equal((await canAiAutoReply({ lineId: 'cveeez', conversation: {}, nowMs: now }, deps)).allowed, true);
  assert.equal((await canAiAutoReply({ brand: 'makkah-store', conversation: {}, nowMs: now }, deps)).allowed, true);
  decision = { ok: false, reason: 'human_active' };
  assert.equal((await canAiAutoReply({ brand: 'makkah-store', conversation: {}, nowMs: now }, deps)).reason, 'human_active');
  assert.equal((await canAiAutoReply({ lineId: 'cveeez', conversation: {}, nowMs: now }, deps)).reason, 'human_active');
  decision = { ok: false, reason: 'outside_ai_window' };
  assert.equal((await canAiAutoReply({ brand: 'cveeez', conversation: {}, nowMs: now }, deps)).allowed, false);
  const handoff = { brand: 'cveeez', conversation: {}, nowMs: now, anyHour: true };
  let forwarded: { anyHour?: boolean } | undefined;
  const human = await canAiAutoReply(handoff, { canAiTakeOver: async (_line, _now, _brand, opts) => {
    forwarded = opts;
    return { ok: false, reason: 'human_active' };
  } });
  assert.deepEqual(forwarded, { anyHour: true });
  assert.deepEqual(human, { allowed: false, reason: 'human_active' });
  const before = calls;
  await canAiAutoReply({ brand: 'cveeez', conversation: { aiPaused: true }, nowMs: now }, deps);
  assert.equal(calls, before, 'cheap conversation block makes no policy reads');
  for (const mode of ['enforce', 'off']) {
    process.env.AI_GATE_MODE = mode;
    assert.equal((await canAiAutoReply({ ...handoff, conversation: { aiPaused: true } }, deps)).reason, 'ai_paused');
    assert.equal((await canAiAutoReply({ ...handoff, conversation: { lastHumanReplyAt: now } }, deps)).reason, 'human_replied_recently');
    assert.equal((await canAiAutoReply({ ...handoff, conversation: { optedOut: true } }, deps)).reason, 'opted_out');
    decision = { ok: true, reason: 'any_settings' };
    for (let hour = 0; hour < 24; hour++) {
      for (const conversation of [{}, { aiPaused: true }, { lastHumanReplyAt: now }]) {
        assert.equal((await canAiAutoReply({ lineId: 'promptmaster', conversation, nowMs: now + hour * 3600000 }, deps)).reason, 'line_suggestion_only');
      }
    }
  }
  assert.equal((await canAiAutoReply({ brand: 'unknown', conversation: { aiPaused: true }, nowMs: now }, deps)).allowed, true);
  if (previousMode === undefined) delete process.env.AI_GATE_MODE;
  else process.env.AI_GATE_MODE = previousMode;
  console.log('✓ policy mapping, PromptMaster suggestion-only, pause, opt-out, cooldown, human and time gates');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
