import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import { questionDispatchPatch, questionReplyIsCurrent } from '../sanad/funnel/question-dispatch';
import type { FunnelInput, FunnelServices, FunnelState } from '../sanad/funnel/types';
import { commitTurn } from '../sanad/funnel/store';
import { Stage5Memory } from './sanad-stage5a-memory';

const services = { moderatorActive: async () => true, previewAvailability: async () => 'available',
  gmailAvailable: () => false } as unknown as FunnelServices;
const inbound = (atMs: number, quotedRef?: string): FunnelInput => ({ kind: 'inbound', adLead: false,
  message: { id: `synthetic_${atMs}`, atMs, quotedRef, text: '1', kind: 'text', file: null } });
function state(): FunnelState {
  const s = initialFunnelState({ nowMs: 1 }); s.stage = 'onboarding';
  s.consent = { atMs: 2, inboundId: 'processing', reply: '1', version: 'consent-v2' };
  s.paid = { atMs: 3, activationId: 'synthetic', by: 'staff' };
  s.onboarding = { step: 'apply_consent', retries: 0, answers: {}, question: { atMs: 10, inboundId: 'prior', index: 0 } };
  return s;
}
async function main() {
  const pending = state();
  for (const at of [9, 10, 11, 100]) {
    const r = await step(pending, inbound(at), services);
    assert.equal(r.state.applyConsent, null); assert.equal(r.consents.length, 0); assert.equal(r.replies.length, 1);
  }
  const delivered = state(); delivered.onboarding!.question = { atMs: 10, inboundId: 'prior', index: 0, sentAtMs: 20, messageRef: 'question' };
  assert.equal((await step(delivered, inbound(19), services)).consents.length, 0);
  assert.equal((await step(delivered, inbound(21, 'older-question'), services)).consents.length, 0);
  assert.equal((await step(delivered, inbound(21, 'question'), services)).state.applyConsent?.decision, 'granted');
  const legacy = state(); delete legacy.onboarding!.question;
  assert.equal((await step(legacy, inbound(21), services)).state.applyConsent?.decision, 'granted');
  const upgraded = await step(legacy, inbound(21, 'old'), services);
  assert.equal(upgraded.consents.length, 0); assert(upgraded.state.onboarding?.question);
  assert.equal((await step(upgraded.state, inbound(22), services)).consents.length, 0);
  // A conversation already partway through onboarding at deploy time advances once,
  // then uses the same delivery fence as every newly issued question.
  const legacyMiddle = state(); legacyMiddle.onboarding = { step: 'salary', retries: 0, answers: { residency: { governorate: 'cairo', metro: 'greater_cairo', text: 'القاهرة' } } };
  const salaryInput = inbound(21); if (salaryInput.kind === 'inbound') salaryInput.message.text = '8000';
  const salary = await step(legacyMiddle, salaryInput, services);
  assert.equal(salary.state.onboarding?.step, 'current_employer');
  assert.equal(salary.state.onboarding?.answers.salaryFloorEgp, 8000);
  const employerInput = inbound(22); if (employerInput.kind === 'inbound') employerInput.message.text = 'لا';
  assert.equal((await step(salary.state, employerInput, services)).state.onboarding?.step, 'current_employer');
  salary.state.onboarding!.question = questionDispatchPatch(salary.state, 'synthetic_21', 0, 23)['state.onboarding.question'];
  if (employerInput.kind === 'inbound') employerInput.message.atMs = 24;
  assert.equal((await step(salary.state, employerInput, services)).state.onboarding?.step, 'excluded');
  const processing = initialFunnelState({ nowMs: 1 }); processing.stage = 'consent';
  processing.processingNotice = { atMs: 2, inboundId: 'queued' };
  assert.equal((await step(processing, inbound(100), services)).state.consent, null, 'creation time is never dispatch proof');
  delete processing.processingNotice;
  assert.equal((await step(processing, inbound(100), services)).state.consent, null, 'processing has no legacy exception');
  const card = state(); card.stage = 'card';
  card.profile = { track: 'accounting', roleIds: ['acc_general'], years: 1, cityText: null, governorate: null, metro: null,
    gender: 'male', militaryStatus: null, nationality: 'EG', certificates: [], skills: [], currentEmployer: null, summaryAr: 'افتراضي', facts: [] };
  card.profileDemographics = { gender: 'male', militaryStatus: null, nationality: 'EG', confirmed: false };
  card.cardQuestion = { atMs: 10, inboundId: 'card', index: 0 };
  assert.equal((await step(card, inbound(11), services)).state.profileConfirmedAtMs, null);
  card.cardQuestion.sentAtMs = 20; card.cardQuestion.messageRef = 'current-card';
  assert.equal((await step(card, inbound(21, 'old-card'), services)).state.profileConfirmedAtMs, null);
  delete card.cardQuestion;
  assert.equal((await step(card, inbound(21), services)).state.profileConfirmedAtMs, 21, 'one unquoted legacy card answer');
  // Double tap: first answer advances to a new question; second tap predates that question's dispatch.
  const before = state(); before.onboarding = { step: 'excluded', retries: 0, answers: {}, question: { atMs: 10, inboundId: 'excluded', sentAtMs: 20 } };
  const first = await step(before, { kind: 'inbound', adLead: false, message: { id: 'tap1', atMs: 21, text: 'لا', kind: 'text', file: null } }, services);
  assert.equal(first.state.onboarding?.step, 'apply_consent');
  assert.equal((await step(first.state, inbound(22), services)).consents.length, 0);
  const patch = questionDispatchPatch(first.state, 'tap1', 0, 30, 'sent-question');
  assert.equal(patch['state.onboarding.question']?.sentAtMs, 30);
  assert.deepEqual(questionDispatchPatch(first.state, 'superseded', 0, 30), {});
  const legacyNotice = state(); legacyNotice.processingNotice = { atMs: 1, inboundId: 'activation' };
  assert.deepEqual(questionDispatchPatch(legacyNotice, 'activation', 0, 30, undefined, 'unrelated greeting'), {});
  assert(!questionReplyIsCurrent({ atMs: 1, inboundId: 'x', sentAtMs: 20 }, { atMs: 21, quotedRef: 'unknown' }));
  // Simulator proof is stamped only when the transcript commits, never during the engine step.
  const mem = new Stage5Memory();
  mem.seed('sanad_conversations/sim', { transport: 'sim', state: before, subjectId: 'synthetic_subject', revokedSubjects: [], seq: 0,
    lease: { owner: 'lease', untilMs: 1000 }, createdAtMs: 1, updatedAtMs: 1 });
  await commitTurn(mem.db, { convId: 'sim', owner: 'lease', nowMs: 25, inboundId: 'tap1', state: first.state,
    replies: first.replies, transcript: [], consents: [], events: [], handoff: null, rotateSubject: false });
  assert.equal(mem.rows.get('sanad_conversations/sim')!.state.onboarding.question.sentAtMs, 25);
  assert.equal((await step(mem.rows.get('sanad_conversations/sim')!.state, inbound(26), services)).state.applyConsent?.decision, 'granted');
  console.log('PASS stage5a consent: early/double taps, wrong quotes, legacy once, processing proof and simulator commit');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });

// Review 2026-12-22: a re-sent notice keeps the first delivery time and accepts a quote of any delivered copy.
{
  const current = questionReplyIsCurrent;
  const resent = { atMs: 50, inboundId: 'i2', sentAtMs: 200, messageRef: 'ref2', firstSentAtMs: 100, priorRefs: ['ref1'] };
  assert.equal(current(resent, { atMs: 150 }), true, 'after the first copy, before the second');
  assert.equal(current(resent, { atMs: 90 }), false, 'before any copy');
  assert.equal(current(resent, { atMs: 250, quotedRef: 'ref1' }), true, 'quote of the first copy');
  assert.equal(current(resent, { atMs: 250, quotedRef: 'ref2' }), true, 'quote of the second copy');
  assert.equal(current(resent, { atMs: 250, quotedRef: 'other' }), false, 'quote of another message');
  const pending = { atMs: 50, inboundId: 'i2', firstSentAtMs: 100, priorRefs: ['ref1'] };
  assert.equal(current(pending, { atMs: 150 }), true, 'the second copy not sent yet');
}
