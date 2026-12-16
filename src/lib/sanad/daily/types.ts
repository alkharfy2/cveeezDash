export interface DigestItem {
  n: number; applicationId: string; allocId: string; channel: 'email' | 'kit';
  title: string; employerLabel: string; city: string | null;
  /** Actual allocation recipient domain only; absent on older stored digests. */
  destinationDomain?: string | null;
  contentHash: string;
  /** Captured at build time; absent on live items and older stored digests. */
  test?: true;
  auto?: boolean;
  /** Current allocation cutoff, resolved in Cairo by the digest service. */
  replyDeadlineLocal?: string;
  /** DECISIONS #82: kit items show their apply link in the morning list itself. */
  applyUrl?: string | null;
}
/** Published item mappings are immutable. An unsent translation-only skip may be rebuilt in place. */
export interface Digest {
  gmailReconnect?: string;
  messageRef?: string;
  sentAtMs?: number;
  kitRefs?: Record<string, string>;
  convId: string; ymd: string; createdAtMs: number; subjectId: string; items: DigestItem[];
  status: 'built' | 'skipped'; reason?: string; turnCommittedAtMs?: number; deliveredAtMs?: number;
  /** Build time only: an item was dropped because the master translation is not approved yet. */
  awaitingTranslation?: true;
  /** A same-day recovered list uses no additional proactive customer turn. */
  translationRecovery?: true;
}
export type DigestSelection = { kind: 'numbers'; numbers: number[] } | { kind: 'all' } | { kind: 'none' };
/** Approved numbers exclude customer-approved items that still need the team's quality review. */
export type DigestReply = { kind: 'clarify' } | { kind: 'closed' } | { kind: 'result'; approved: number[]; awaitingReview: number[]; refused: { n: number; reason: string }[]; declined: boolean; summaryAtLocal?: string; test?: boolean;
  /** A repeated approval of an item that already went out (kit queued/delivered, email past `reserved`): acknowledged, never promised again. */
  alreadySent?: { n: number; channel: 'email' | 'kit' }[] };

export interface SummarySent { n: number; allocId: string; applicationId: string; title: string; employerLabel: string; test?: true }
export interface SummaryKit extends SummarySent { fileId: string; contentHash: string; coverText: string; applyUrl: string;
  /** DECISIONS #84: the stored Telegram post text, delivered with the kit when present. */
  postText?: string }
export interface WeeklyReport {
  emailsSent: number; kitsDelivered: number;
  asked: { n: number; allocId: string; title: string; employerLabel: string }[];
}
/** Content and numbering are immutable; only turn/delivery metadata may change. */
export interface Summary {
  messageRef?: string;
  kitRefs?: Record<string, string>;
  convId: string; subjectId: string; ymd: string; createdAtMs: number;
  status: 'built' | 'skipped'; reason?: string; turnCommittedAtMs?: number; deliveredAtMs?: number;
  sent: SummarySent[]; unanswered: number; kits: SummaryKit[]; weekly: WeeklyReport | null; extras: string[];
  offers: ('autopilot')[];
  /** K3: today's approved items still with the reviewers, and items the reviewers took out. */
  reviewing?: number; rejected?: number;
  /** Review round 2, S3#16: approved emails whose send failed for good today (released 'send_failed'). */
  failed?: number;
}
