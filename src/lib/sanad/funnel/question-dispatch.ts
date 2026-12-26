import { createHash } from 'node:crypto';
import { gapKey } from '../cv/gaps';
import { AI_NOTICE, CONSENT_DETAILS, CONSENT_NOTICE, CONSENT_NOTICE_V1, EARLY_FILE_NOTICE, isOfferQuestion, JOB_FIELDS_MENU, offerVersion, paymentListOf } from './copy';
import { guidedNotice } from './guided-copy';
import { CONSENT_NOTICE_VERSION, type FunnelState, type InboundMessage, type QuestionDispatch } from './types';

const DETAILED = `${CONSENT_NOTICE_VERSION}-details`;
/** The version of the consent notice this outbound carries, or null when it asks nothing about consent. */
export const consentNoticeVersion = (text: string): string | null => guidedNotice(text) ?? (text === EARLY_FILE_NOTICE ? `${CONSENT_NOTICE_VERSION}-file`
  : text === CONSENT_DETAILS ? DETAILED : text.endsWith(CONSENT_NOTICE) ? CONSENT_NOTICE_VERSION : null);
/** A delivered notice stands for another copy of itself, and the full details stand for the short notice: never the reverse. */
export const noticeCovers = (delivered: string | null | undefined, asked: string | undefined): boolean => asked !== undefined
  && (delivered === asked || delivered === DETAILED && asked === CONSENT_NOTICE_VERSION);

/** A question sent again keeps when its first copy was delivered, so a reply after that copy still answers it. */
export function resentQuestion<Q extends QuestionDispatch>(question: Q, delivered: QuestionDispatch | null | undefined): Q {
  const first = delivered?.firstSentAtMs ?? delivered?.sentAtMs, last = Math.max(...[question.lastSentAtMs, delivered?.lastSentAtMs, delivered?.sentAtMs, first].map(t => t ?? 0));
  return first == null ? question : { ...question, lastSentAtMs: last, firstSentAtMs: Math.min(question.firstSentAtMs ?? question.sentAtMs ?? first, first),
    priorRefs: [...new Set([...(question.priorRefs ?? []), ...(delivered?.priorRefs ?? []), ...(delivered?.messageRef ? [delivered.messageRef] : [])])].slice(-5) };
}

/** The payment methods close with the owner's own text or list; the headline above it changes with the plan. Only a hash is kept: it names wallets. */
export const methodsVersion = (text: string): string => createHash('sha256').update(paymentListOf(text) ?? text.trimEnd().slice(-80)).digest('hex').slice(0, 12);
/** The same notice or menu, word for word: whichever copy arrived first asked the question. */
function asksTheSame(path: string, version: string | undefined, text: string): boolean {
  return path === 'state.processingNotice' ? noticeCovers(consentNoticeVersion(text), version)
    : path === 'state.payment.menu' ? version !== undefined && methodsVersion(text) === version
    : path === 'state.offerQuestion' ? isOfferQuestion(text) && offerVersion(text) === version : path === 'state.jobSearch.menu' && text.includes(JOB_FIELDS_MENU);
}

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

/** When the newest copy they had seen before `atMs` arrived. */
export function lastSeenAt(question: QuestionDispatch | null | undefined, atMs: number): number | null {
  const seen = [question?.sentAtMs, question?.lastSentAtMs, question?.firstSentAtMs].filter((t): t is number => t != null && t < atMs);
  return seen.length ? Math.max(...seen) : null;
}

/** This message has reached them: if it carries «بقرا رسايلك وبسمع الفويسات», they have been told. A reply that was cancelled on its way told them nothing. */
export const noticePatch = (state: Pick<FunnelState, 'readsToldAtMs'>, text: string, sentAtMs: number, sameSubject = true): { 'state.readsToldAtMs'?: number } =>
  sameSubject && state.readsToldAtMs == null && text.includes(AI_NOTICE) ? { 'state.readsToldAtMs': sentAtMs } : {};

type DispatchPatch = Partial<Record<'state.processingNotice' | 'state.cardQuestion' | 'state.onboarding.question'
  | 'state.jobSearch.menu' | 'state.offerQuestion' | 'state.payment.menu' | 'state.master.interview.question' | 'state.guided.question', QuestionDispatch>> & { 'state.master.offered'?: NonNullable<FunnelState['master']>['offered'] };

/** Shared by actual sends, dry-run dispatch and committed simulator transcripts. */
export function questionDispatchPatch(state: FunnelState, turnKey: string, index: number,
  sentAtMs: number, messageRef?: string, text?: string, sameSubject = true): DispatchPatch {
  const patch: DispatchPatch = {};
  const master = state.master, i = master?.interview;
  for (const [path, question] of [
    ['state.processingNotice', state.processingNotice], ['state.cardQuestion', state.cardQuestion],
    ['state.onboarding.question', state.onboarding?.question],
    ['state.jobSearch.menu', state.jobSearch?.menu], ['state.offerQuestion', state.offerQuestion], ['state.payment.menu', state.payment?.menu],
    ['state.master.interview.question', i?.question], ['state.guided.question', state.guided?.question],
  ] as const) {
    const matchesReply = question?.index === undefined
      ? path === 'state.processingNotice' && text === CONSENT_NOTICE_V1 : question.index === index;
    if (question && matchesReply && turnKey === (question.inboundId ?? `evt${question.atMs}`)) {
      patch[path] = { ...question, sentAtMs, ...(messageRef ? { messageRef } : {}) };
    } else if (question && text && asksTheSame(path, 'version' in question ? question.version : undefined, text)
      // A copy still on the wire while the customer erased everything proves nothing about who starts again after it.
      && sameSubject) {
      // Campaign 2026-12-22: two lists queued back to back; the first copy's delivery belonged to no pending question, so
      // «1», «موافق» and «1موافق» were each «before the notice» and brought the same question three more times.
      patch[path] = resentQuestion(question, { atMs: question.atMs, inboundId: null, sentAtMs, ...(messageRef ? { messageRef } : {}) });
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
