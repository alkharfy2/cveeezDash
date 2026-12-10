import { erasureActive } from '../funnel/erasure';
import type { DocumentData } from 'firebase-admin/firestore';
import type { MasterDoc } from '../cv/store';
import type { Conversation } from '../funnel/store';
import type { FunnelState } from '../funnel/types';
import { digestSkipReason } from './store';

export const MASTER_REMINDERS = 'sanad_master_reminders';
export const MASTER_REMINDER_VERSIONS = 'sanad_master_reminder_versions';
export const masterReminderId = (convId: string, ymd: string) => `${convId}_${ymd}`;
/** The customer gets a night to answer before the first reminder (no reminder minutes after the PDF). */
export const MASTER_REMINDER_MIN_AGE_MS = 12 * 60 * 60 * 1000;
export const MASTER_REMINDER_MAX_PER_HASH = 3;

/** Approval is a cv_review question, so use all digest guards with that one stage exception. */
export function masterReminderSkipReason(state: FunnelState): string | null {
  return digestSkipReason({ ...state, stage: state.stage === 'cv_review' ? 'active' : state.stage })
    ?? (state.stage !== 'cv_review' || state.master?.status !== 'awaiting'
      || state.master.interview && state.master.interviewDone
      || !state.master.interview && state.master.offered?.interviewQuestion ? 'not_waiting' : null);
}

export function masterReminderCurrent(conv: Conversation, master: MasterDoc | undefined, sub: DocumentData | undefined,
  expected: { hash: string; version: number }, nowMs: number): boolean {
  const offered = conv.state.master?.offered;
  return !erasureActive(conv.state, conv.purge) && masterReminderSkipReason(conv.state) === null
    && master?.subjectId === conv.subjectId && master.status === 'awaiting_approval'
    && master.current.hash === expected.hash && master.current.version === expected.version
    && (conv.state.master?.interview ? master.interviewDraft === true : master.pdf?.masterHash === expected.hash)
    && conv.state.master?.hash === expected.hash && conv.state.master.version === expected.version
    && (conv.state.master?.interview || !offered?.interviewQuestion)
    && offered?.hash === expected.hash && offered.version === expected.version && offered.sentAtMs <= nowMs - MASTER_REMINDER_MIN_AGE_MS
    && sub?.status === 'active' && typeof sub.endsAtMs === 'number' && sub.endsAtMs > nowMs && sub.expiredAtMs == null;
}
