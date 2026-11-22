import type { ConversationScoreInput, ConversationScoreOutput } from '@/ai/flows/conversation-score';
import { filterGatewayHistoryMessages } from '@/lib/sanad/gateway/privacy';
import { evidenceText, prepareModeratorEvidence, validateReviewEvidence, type EvidenceMessage, type ReviewStaff } from '@/lib/quality/conversation-evidence';
import { computeQualityTotal, computeTotal, SCORE_CRITERIA, type CriterionResult, type ScoreCriterion, type ScoreWeights } from '@/lib/quality/score-model';
import { conversationReviewRevision, REVIEW_VERSION, type ConversationReviewDoc, type ReviewChannel } from '@/lib/quality/review-contract';

export const REVIEW_JOB_COLLECTION = 'conversation_review_jobs';
export const REVIEW_WORKER_COLLECTION = 'conversation_review_worker';
export const REVIEW_QUIET_MS = 12 * 60 * 60_000;
export const TRANSCRIPT_MAX_MESSAGES = 5000;
export const TRANSCRIPT_MAX_CHARACTERS = 140_000;

/** Query by document id, so missing message timestamps do not disappear from the evidence. */
export async function loadReviewTranscript<T extends EvidenceMessage>(
  fetchPage: (afterId: string | null, limit: number) => Promise<T[]>,
  maxMessages = TRANSCRIPT_MAX_MESSAGES,
): Promise<{ messages: T[]; truncated: boolean }> {
  const messages: T[] = [];
  let after: string | null = null;
  for (;;) {
    const limit = Math.min(200, maxMessages + 1 - messages.length);
    const page = await fetchPage(after, limit);
    if (!page.length) return { messages, truncated: false };
    if (after !== null && page[0].id <= after) throw new Error('transcript_cursor_did_not_advance');
    messages.push(...page);
    if (messages.length > maxMessages) return { messages: messages.slice(0, maxMessages), truncated: true };
    after = page.at(-1)!.id;
    if (page.length < limit) return { messages, truncated: false };
  }
}

export function reviewRetryDelay(attempts: number): number {
  return Math.min(6 * 60 * 60_000, 5 * 60_000 * 2 ** Math.min(10, Math.max(0, attempts - 1)));
}

export interface ReviewJob {
  channel: ReviewChannel; conversationId: string; sourceRevision: string;
  attempts: number; retryAt: unknown; enqueuedAt: unknown; lastError?: string;
}

/** Alternate channels and fresh/archive scans; one busy number cannot monopolise discovery. */
export function interleaveReviewCandidates<T>(groups: T[][]): T[] {
  const out: T[] = [];
  const largest = Math.max(0, ...groups.map(group => group.length));
  for (let i = 0; i < largest; i++) for (const group of groups) if (i < group.length) out.push(group[i]);
  return out;
}

function isSold(conversation: Record<string, unknown>): boolean {
  const tags = Array.isArray(conversation.tags) ? conversation.tags.map(String) : [];
  return conversation.ownerLocked === true || tags.some(tag => ['purchased', 'completed'].includes(tag)) ||
    Number(conversation.financialPaid ?? conversation.paidAmount ?? 0) > 0;
}

/** Pure worker boundary. Tests inject an AI stub; non-numeric cases never call a model. */
export async function evaluateConversationReviews(input: {
  channel: ReviewChannel; conversationId: string; conversation: Record<string, unknown>;
  messages: EvidenceMessage[]; staff: ReadonlyMap<string, ReviewStaff>; weights: ScoreWeights;
  now: unknown; truncated?: boolean; serviceContext: string;
  score: (input: ConversationScoreInput) => Promise<ConversationScoreOutput>;
}): Promise<ConversationReviewDoc[]> {
  const { channel, conversationId, conversation, staff, weights, now } = input;
  const sourceRevision = conversationReviewRevision(channel, conversation);
  const messages = filterGatewayHistoryMessages(input.messages);
  const characterCount = messages.reduce((sum, message) => sum + evidenceText(message).length + 180, 0);
  const truncated = input.truncated === true || characterCount > TRANSCRIPT_MAX_CHARACTERS;
  const evidence = prepareModeratorEvidence(messages, conversation, staff, truncated);
  const documents: ConversationReviewDoc[] = [];
  for (const participant of evidence) {
    const doc: ConversationReviewDoc = {
      version: REVIEW_VERSION, channel, conversationId, moderatorId: participant.moderatorId,
      moderatorName: participant.moderatorName, status: participant.status,
      attribution: participant.attribution, criteria: null, total: null, qualityTotal: null, weights,
      sold: isSold(conversation), clientIntent: null, summary: '', reason: participant.reason ?? undefined,
      medianReplyMinutes: participant.medianReplyMinutes, messageCount: participant.messageCount,
      transcriptTruncated: truncated, sourceRevision, sourceLastMessageAt: conversation.lastMessageAt ?? null,
      createdAt: now, evaluatedAt: now,
    };
    if (participant.status === 'scored') {
      try {
        const output = await input.score({
          transcript: participant.transcript, moderatorName: participant.moderatorName,
          moderatorId: participant.moderatorId!, channel, serviceContext: input.serviceContext,
          medianReplyMinutes: participant.medianReplyMinutes ?? undefined, sold: doc.sold,
        });
        const criteria = Object.fromEntries(SCORE_CRITERIA.map(key => [key, output[key]])) as Record<ScoreCriterion, CriterionResult>;
        if (SCORE_CRITERIA.some(key => !criteria[key]) || !validateReviewEvidence(criteria, participant.targetMessages)) {
          throw new Error('invalid_or_fabricated_evidence');
        }
        const qualityTotal = computeQualityTotal(criteria, weights);
        if (qualityTotal === null) {
          doc.status = 'insufficient'; doc.reason = 'no_observable_criteria';
        } else {
          doc.criteria = criteria; doc.qualityTotal = qualityTotal;
          doc.total = computeTotal(criteria, doc.sold, weights);
          doc.clientIntent = output.clientIntent;
          doc.summary = String(output.summary || '').slice(0, 1500);
          delete doc.reason;
        }
      } catch (error) {
        doc.status = 'failed';
        doc.reason = error instanceof Error && error.message === 'invalid_or_fabricated_evidence'
          ? error.message : 'model_evaluation_failed';
      }
    }
    if (!doc.summary) doc.summary = doc.reason ?? 'no_numeric_evidence';
    // Firestore refuses undefined object fields; optional failure explanations are omitted.
    if (doc.reason === undefined) delete doc.reason;
    documents.push(doc);
  }
  return documents;
}
