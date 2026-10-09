import assert from 'node:assert/strict';
import { canAiAutoReply, aiPolicyLine, conversationAiPermission, HUMAN_REPLY_COOLDOWN_MS, type AiReplyDependencies } from '../whatsapp/ai-policy-gate';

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
  decision = { ok: false, reason: 'human_active' };
  assert.equal((await canAiAutoReply({ lineId: 'cveeez', conversation: {}, nowMs: now }, deps)).reason, 'human_active');
  decision = { ok: false, reason: 'outside_ai_window' };
  assert.equal((await canAiAutoReply({ brand: 'cveeez', conversation: {}, nowMs: now }, deps)).allowed, false);
  const before = calls;
  await canAiAutoReply({ brand: 'cveeez', conversation: { aiPaused: true }, nowMs: now }, deps);
  assert.equal(calls, before, 'cheap conversation block makes no policy reads');
  for (const mode of ['enforce', 'off']) {
    process.env.AI_GATE_MODE = mode;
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
