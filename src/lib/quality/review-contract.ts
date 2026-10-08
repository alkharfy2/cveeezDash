import type { CriterionResult, ScoreCriterion, ScoreWeights } from './score-model';

export const REVIEW_CHANNELS = ['official', 'sales', 'gateway', 'messenger'] as const;
export type ReviewChannel = typeof REVIEW_CHANNELS[number];
export const REVIEW_STATUSES = ['scored', 'pending', 'unanswered', 'insufficient', 'unattributed', 'failed', 'automated'] as const;
export type ReviewStatus = typeof REVIEW_STATUSES[number];
export const REVIEW_VERSION = 3 as const;
export const REVIEW_COLLECTION = 'conversation_reviews';
export const REVIEW_COVERAGE_COLLECTION = 'conversation_review_coverage';
export const REVIEW_SOURCES: Record<ReviewChannel, { conversations: string; messages: string }> = {
  official: { conversations: 'whatsapp_conversations', messages: 'whatsapp_messages' },
  sales: { conversations: 'sales_whatsapp_conversations', messages: 'sales_whatsapp_messages' },
  gateway: { conversations: 'gateway_conversations', messages: 'gateway_messages' },
  messenger: { conversations: 'messenger_conversations', messages: 'messenger_messages' },
};

export function reviewThreadId(channel: ReviewChannel, conversationId: string): string {
  return `${channel}__${encodeURIComponent(conversationId).replace(/_/g, '%5F')}`;
}
export function reviewDocumentId(channel: ReviewChannel, conversationId: string, moderatorId: string | null): string {
  return `${reviewThreadId(channel, conversationId)}__${moderatorId ? `uid_${encodeURIComponent(moderatorId).replace(/_/g, '%5F')}` : 'unattributed'}`;
}
export function reviewDateMs(value: unknown): number {
  if (value == null || value === '') return 0;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  const stamp = value as { toMillis?: () => number; seconds?: number; nanoseconds?: number; _seconds?: number; _nanoseconds?: number };
  if (typeof stamp.toMillis === 'function') return stamp.toMillis();
  const seconds = stamp.seconds ?? stamp._seconds;
  if (typeof seconds === 'number') return seconds * 1000 + Math.floor((stamp.nanoseconds ?? stamp._nanoseconds ?? 0) / 1e6);
  const n = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(n) ? n : 0;
}
function revisionStamp(value: unknown): string {
  const stamp = value as { seconds?: number; nanoseconds?: number; _seconds?: number; _nanoseconds?: number } | null;
  const seconds = stamp?.seconds ?? stamp?._seconds;
  return typeof seconds === 'number' ? `${seconds}:${stamp?.nanoseconds ?? stamp?._nanoseconds ?? 0}` : String(reviewDateMs(value));
}

/** The worker and reader must agree on freshness; review markers are deliberately excluded. */
export function conversationReviewRevision(channel: ReviewChannel, conversation: Record<string, unknown>): string {
  return JSON.stringify([
    REVIEW_VERSION, channel, revisionStamp(conversation.lastMessageAt), revisionStamp(conversation.updatedAt),
    revisionStamp(conversation.qcEvidenceUpdatedAt),
    Number(conversation.messageCount) || 0, String(conversation.lastMessage ?? ''),
    String(conversation.assignedModerator ?? ''), String(conversation.ownerModerator ?? ''),
    conversation.ownerLocked === true, String(conversation.lastMessageDirection ?? ''),
    revisionStamp(conversation.lastHumanReplyAt), Number(conversation.financialPaid ?? conversation.paidAmount ?? 0) || 0,
    String(conversation.linkedTaskId ?? conversation.taskId ?? ''),
    Array.isArray(conversation.tags) ? conversation.tags.map(String).sort() : [],
  ]);
}

export interface ConversationReviewDoc {
  version: 3;
  conversationId: string;
  channel: ReviewChannel;
  moderatorId: string | null;
  moderatorName: string;
  status: ReviewStatus;
  criteria: Record<ScoreCriterion, CriterionResult> | null;
  total: number | null;
  qualityTotal: number | null;
  weights?: ScoreWeights;
  sold: boolean;
  clientIntent: 'hot' | 'warm' | 'cold' | null;
  summary: string;
  reason?: string;
  messageCount: number;
  medianReplyMinutes: number | null;
  sourceRevision: string;
  sourceLastMessageAt: unknown;
  createdAt: unknown;
  evaluatedAt: unknown;
  attribution: 'message_sender' | 'assigned_owner' | 'unknown';
  transcriptTruncated: boolean;
}

/** One inventory marker per thread, including threads that cannot honestly receive a numeric grade. */
export interface ConversationReviewCoverageDoc {
  version: 3;
  conversationId: string;
  channel: ReviewChannel;
  sourceRevision: string;
  sourceLastMessageAt: unknown;
  evaluatedAt: unknown;
  moderatorIds: string[];
  status: ReviewStatus;
}
export interface ReviewCoverage {
  total: number; scored: number; pending: number; unanswered: number; insufficient: number;
  unattributed: number; failed: number; automated: number;
}
export function emptyReviewCoverage(): ReviewCoverage {
  return { total: 0, scored: 0, pending: 0, unanswered: 0, insufficient: 0, unattributed: 0, failed: 0, automated: 0 };
}
export interface QualityReviewRow {
  id: string; conversationId: string; channel: ReviewChannel; moderatorId: string | null; moderatorName: string;
  status: ReviewStatus; total: number | null; weightedTotal: number | null; sold: boolean | null;
  clientIntent: 'hot' | 'warm' | 'cold' | null; summary: string; reason: string;
  criteria: Record<ScoreCriterion, CriterionResult> | null;
  medianReplyMinutes: number | null; messageCount: number; createdAt: number; evaluatedAt: number;
  sourceLastMessageAt: number; transcriptTruncated: boolean;
}
export interface QualitySummary {
  count: number; avg: number | null; sold: number;
  criteriaAvg: Record<ScoreCriterion, number | null>; weakest: ScoreCriterion | null;
}
export interface QualityModeratorRollup extends QualitySummary {
  moderatorId: string; moderatorName: string; trend: number | null; coverage: ReviewCoverage;
}
export interface QualityResponse {
  days: number; scope: 'all' | 'moderator' | 'self'; weights: ScoreWeights;
  coverage: ReviewCoverage; overall: QualitySummary; rollups: QualityModeratorRollup[]; scores: QualityReviewRow[];
  rowsTotal: number; page: number; pageSize: number; totalPages: number; hasMore: boolean;
  generatedAt: number; range: { start: number; end: number };
}
