import { noticePatch, questionDispatchPatch } from '../sanad/funnel/question-dispatch';
import type { FunnelInput, StepResult } from '../sanad/funnel/types';

/** Synchronous transport for existing engine-only conversation fixtures.
 * Security/fencing suites use the raw engine and real commit/dispatch boundaries instead.
 */
export function deliverTestQuestions(result: StepResult, input: FunnelInput): void {
  const atMs = input.kind === 'inbound' ? input.message.atMs : input.atMs;
  const turn = input.kind === 'inbound' ? input.message.id : input.kind === 'retry_due' ? `retry_${input.retryId}` : `evt${atMs}`;
  result.replies.forEach((reply, index) => {
    const patch = questionDispatchPatch(result.state, turn, index, atMs, undefined, reply.kind === 'text' ? reply.text : undefined);
    if (reply.kind === 'text' && noticePatch(result.state, reply.text, atMs)['state.readsToldAtMs']) result.state.readsToldAtMs = atMs;
    if (patch['state.master.interview.question'] && result.state.master?.interview) {
      result.state.master.interview.question = patch['state.master.interview.question'];
      if (patch['state.master.offered']) result.state.master.offered = patch['state.master.offered'];
    }
    if (patch['state.cardQuestion']) result.state.cardQuestion = patch['state.cardQuestion'];
    if (patch['state.offerQuestion']) result.state.offerQuestion = patch['state.offerQuestion'];
    if (patch['state.payment.menu'] && result.state.payment) result.state.payment.menu = patch['state.payment.menu'];
    if (patch['state.jobSearch.menu'] && result.state.jobSearch) result.state.jobSearch.menu = patch['state.jobSearch.menu'];
    if (patch['state.processingNotice']) result.state.processingNotice = patch['state.processingNotice'];
    if (patch['state.onboarding.question'] && result.state.onboarding) result.state.onboarding.question = patch['state.onboarding.question'];
    if (patch['state.guided.question'] && result.state.guided?.question) result.state.guided.question = { ...result.state.guided.question, ...patch['state.guided.question'] };
  });
}
