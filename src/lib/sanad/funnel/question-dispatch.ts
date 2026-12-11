import { CONSENT_NOTICE_V1 } from './copy';
import type { FunnelState, InboundMessage, QuestionDispatch } from './types';

/** Only an entirely absent card/onboarding field is a pre-deploy legacy question.
 * Quoted legacy answers cannot establish which question was seen. Reasking upgrades it.
 */
export function questionReplyIsCurrent(question: QuestionDispatch | null | undefined,
  message: Pick<InboundMessage, 'atMs' | 'quotedRef'>, legacy = false): boolean {
  if (question === undefined && legacy) return !message.quotedRef;
  return question?.sentAtMs != null && message.atMs > question.sentAtMs
    && (!message.quotedRef || message.quotedRef === question.messageRef);
}

/** Shared by actual sends, dry-run dispatch and committed simulator transcripts. */
export function questionDispatchPatch(state: FunnelState, turnKey: string, index: number,
  sentAtMs: number, messageRef?: string, text?: string): Record<string, QuestionDispatch> {
  const patch: Record<string, QuestionDispatch> = {};
  for (const [path, question] of [
    ['state.processingNotice', state.processingNotice], ['state.cardQuestion', state.cardQuestion],
    ['state.onboarding.question', state.onboarding?.question],
  ] as const) {
    const matchesReply = question?.index === undefined
      ? path === 'state.processingNotice' && text === CONSENT_NOTICE_V1 : question.index === index;
    if (question && matchesReply && turnKey === (question.inboundId ?? `evt${question.atMs}`)) {
      patch[path] = { ...question, sentAtMs, ...(messageRef ? { messageRef } : {}) };
    }
  }
  return patch;
}
