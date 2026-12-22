import { gapKey } from '../cv/gaps';
import { CONSENT_NOTICE_V1 } from './copy';
import type { FunnelState, InboundMessage, QuestionDispatch } from './types';

/** Only an entirely absent card/onboarding field is a pre-deploy legacy question.
 * Quoted legacy answers cannot establish which question was seen. Reasking upgrades it.
 */
export function questionReplyIsCurrent(question: QuestionDispatch | null | undefined,
  message: Pick<InboundMessage, 'atMs' | 'quotedRef'>, legacy = false): boolean {
  if (question === undefined && legacy) return !message.quotedRef;
  const since = question?.firstSentAtMs ?? question?.sentAtMs;
  return since != null && message.atMs > since
    && (!message.quotedRef || message.quotedRef === question?.messageRef || message.quotedRef === question?.reminderRef
      || (question?.priorRefs ?? []).includes(message.quotedRef));
}

type DispatchPatch = Partial<Record<'state.processingNotice' | 'state.cardQuestion' | 'state.onboarding.question'
  | 'state.jobSearch.menu' | 'state.master.interview.question', QuestionDispatch>> & { 'state.master.offered'?: NonNullable<FunnelState['master']>['offered'] };

/** Shared by actual sends, dry-run dispatch and committed simulator transcripts. */
export function questionDispatchPatch(state: FunnelState, turnKey: string, index: number,
  sentAtMs: number, messageRef?: string, text?: string): DispatchPatch {
  const patch: DispatchPatch = {};
  const master = state.master, i = master?.interview;
  for (const [path, question] of [
    ['state.processingNotice', state.processingNotice], ['state.cardQuestion', state.cardQuestion],
    ['state.onboarding.question', state.onboarding?.question],
    ['state.jobSearch.menu', state.jobSearch?.menu],
    ['state.master.interview.question', i?.question],
  ] as const) {
    const matchesReply = question?.index === undefined
      ? path === 'state.processingNotice' && text === CONSENT_NOTICE_V1 : question.index === index;
    if (question && matchesReply && turnKey === (question.inboundId ?? `evt${question.atMs}`)) {
      patch[path] = { ...question, sentAtMs, ...(messageRef ? { messageRef } : {}) };
    }
  }
  const dispatched = patch['state.master.interview.question'];
  if (dispatched && i?.current && master?.hash && master.version != null) {
    patch['state.master.offered'] = { hash: master.hash, version: master.version, sentAtMs, interviewQuestion: true,
      questionId: { gapKey: gapKey(i.current), atMs: dispatched.atMs } };
  }
  if (i?.question?.reminderTurnKey === turnKey && messageRef && text === i.prompt) {
    patch['state.master.interview.question'] = { ...i.question, reminderRef: messageRef };
  }
  return patch;
}
