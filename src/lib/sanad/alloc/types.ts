import type { SanadTrack } from '../jobs/roles';

export const ALLOC_COL = {
  allocations: 'sanad_allocations', vacancy: 'sanad_alloc_vacancy', employer: 'sanad_alloc_employer',
  inbox: 'sanad_alloc_inbox', customerDay: 'sanad_alloc_customer_day',
} as const;
export type AllocScope = 'live' | 'test';
export type AllocState = 'reserved' | 'authorised' | 'consumed' | 'delivered' | 'released';
export type HoldingState = Exclude<AllocState, 'released'>;
export type ReleaseReason = 'ack_timeout' | 'unapproved' | 'kit_undelivered' | 'declined' | 'subscription_inactive'
  | 'vacancy_changed' | 'send_failed' | 'merged_over_cap' | 'over_cap' | 'admin' | 'incomplete_email' | 'review_rejected'
  | 'content_changed' | 'digest_excluded';
export type OutcomeKind = 'called' | 'interview' | 'rejected' | 'no_response';
export interface AllocHistory { state: AllocState; atMs: number; by: string; reason?: string }
export interface Allocation {
  allocId: string; scope: AllocScope; convId: string; vacancyId: string; sourcePostingId: string;
  sourcePostingUpdatedAtMs: number | null; employerId: string; vacancyEmployerId: string; roleId: string; track: SanadTrack;
  channel: 'email' | 'kit'; applyInbox: string | null; inboxKey: string | null; needsApproval: boolean;
  score: number; tieBreak: string; policyVersion: string; runId: string | null;
  state: AllocState; version: number; applicationId: string; digestYmd: string; ackDeadlineMs: number;
  approvalDeadlineMs: number | null; deliverDeadlineMs: number | null; digestDeliveredAtMs: number | null;
  approvedAtMs: number | null; approvalMode: 'customer' | 'autopilot' | null; authorisedAtMs: number | null;
  authFence: number; authLeaseUntilMs: number | null; authOwner: string | null; consumedAtMs: number | null;
  sendRef: string | null; deliveredAtMs: number | null; deliveryRef: string | null;
  submission: { itemRef: string; atMs: number } | null; outcomes: Partial<Record<OutcomeKind, number>>;
  needsReview: boolean; releasedAtMs: number | null; releaseReason: ReleaseReason | null;
  /** DECISIONS #86: how many times this job was already re-offered after an undelivered kit release. */
  kitReoffers?: number;
  reviewReason?: 'content_changed_after_approval';
  digestExclusionReason?: string;
  bounce?: { atMs: number; by: 'customer' };
  /** K3: an approved kit still under review at the summary keeps its slot until this day's summary (once). */
  kitHeldForYmd?: string;
  /** Send-queue metadata only; neither field spends or releases a ledger slot. */
  dryRecordedApplicationId?: string;
  gmailRetryAtMs?: number;
  history: AllocHistory[]; createdAtMs: number; updatedAtMs: number;
}
export interface VacancyLedger { holders: Record<string, { convId: string; state: HoldingState; atMs: number; reservedAtMs?: number }> }
export interface BackstopEntry { allocId: string; convId: string; atMs: number; reservedAtMs?: number; state: HoldingState }
export interface AppliedEntry { lastAtMs: number | null; activeAllocIds: string[] }
export interface EmployerLedger {
  roles: Record<string, BackstopEntry[]>; applied: Record<string, AppliedEntry>; mergedInto?: string;
}
export interface InboxLedger { sends: number[]; customers?: Record<string, number> }
export interface CustomerDayLedger { reservations: number; sends: number }
