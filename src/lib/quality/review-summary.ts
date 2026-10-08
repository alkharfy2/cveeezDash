import { computeQualityTotal, SCORE_CRITERIA, type ScoreCriterion, type ScoreWeights } from './score-model';
import {
  conversationReviewRevision, emptyReviewCoverage, reviewDateMs, reviewDocumentId, reviewThreadId, REVIEW_VERSION,
  type ConversationReviewCoverageDoc, type ConversationReviewDoc, type QualityModeratorRollup, type QualityResponse,
  type QualityReviewRow, type QualitySummary, type ReviewChannel, type ReviewCoverage, type ReviewStatus,
} from './review-contract';

export interface ReviewInventoryItem { conversationId: string; channel: ReviewChannel; data: Record<string, unknown> }
export interface ReviewStaff { uid: string; name: string }
export interface ReviewSnapshot {
  conversations: ReviewInventoryItem[];
  reviews: ConversationReviewDoc[];
  coverage: ConversationReviewCoverageDoc[];
  staff: ReviewStaff[];
  weights: ScoreWeights;
}
const quietHoursMs = 12 * 60 * 60_000;
const explanations: Record<ReviewStatus, string> = {
  scored: '', pending: 'لم يكتمل تقييم هذه النسخة من المحادثة بعد.',
  unanswered: 'توجد رسالة عميل ولم يثبت رد بشري من الموظف المسؤول؛ لا نختلق درجة جودة.',
  insufficient: 'الأدلة لا تكفي لتقييم رقمي موثوق.', unattributed: 'لا توجد هوية موظف مؤكدة لنسبة العمل إليه.',
  failed: 'تعذّر التقييم؛ المحادثة موجودة في التغطية وتحتاج إعادة محاولة.',
  automated: 'المحادثة تحتوي على رسائل آلية فقط؛ لا تُحسب عملًا بشريًا.',
};
function isStatus(value: unknown): value is ReviewStatus { return typeof value === 'string' && value in explanations; }
function addCoverage(coverage: ReviewCoverage, status: ReviewStatus) { coverage.total++; coverage[status]++; }
function summary(rows: QualityReviewRow[]): QualitySummary {
  const scored = rows.filter(row => row.status === 'scored' && row.total !== null);
  const criteriaAvg = Object.fromEntries(SCORE_CRITERIA.map(criterion => {
    const values = scored.flatMap(row => {
      const result = row.criteria?.[criterion];
      return result?.applicable !== false && typeof result?.score === 'number' && Number.isFinite(result.score) ? [result.score] : [];
    });
    return [criterion, values.length ? Math.round(10 * values.reduce((a, b) => a + b, 0) / values.length) / 10 : null];
  })) as Record<ScoreCriterion, number | null>;
  const weakest = SCORE_CRITERIA.filter(key => criteriaAvg[key] !== null)
    .sort((a, b) => criteriaAvg[a]! - criteriaAvg[b]!)[0] ?? null;
  return { count: scored.length, avg: scored.length ? Math.round(scored.reduce((sum, row) => sum + row.total!, 0) / scored.length) : null,
    sold: scored.filter(row => row.sold).length, criteriaAvg, weakest };
}
function validCriteria(review: ConversationReviewDoc): boolean {
  return !!review.criteria && SCORE_CRITERIA.every(key => {
    const criterion = review.criteria?.[key];
    return !!criterion && (criterion.applicable === false && criterion.score === null
      || typeof criterion.score === 'number' && Number.isFinite(criterion.score) && criterion.score >= 0 && criterion.score <= 20);
  });
}

/** All summaries use the complete inventory. Paging only limits the displayed evidence rows. */
export function buildQualityResponse(snapshot: ReviewSnapshot, input: {
  days: number; scope: QualityResponse['scope']; moderator?: string; page: number; pageSize: number;
  now: number; range: { start: number; end: number };
}): QualityResponse {
  const names = new Map(snapshot.staff.map(staff => [staff.uid, staff.name]));
  const reviews = new Map(snapshot.reviews.map(review => [reviewDocumentId(review.channel, review.conversationId, review.moderatorId), review]));
  const markers = new Map(snapshot.coverage.map(marker => [reviewThreadId(marker.channel, marker.conversationId), marker]));
  const rows: QualityReviewRow[] = [];
  const coverage = emptyReviewCoverage();
  const perModerator = new Map<string, QualityReviewRow[]>();

  for (const conversation of snapshot.conversations) {
    const { channel, conversationId, data } = conversation;
    const lastMessageAt = reviewDateMs(data.lastMessageAt);
    if (lastMessageAt < input.range.start || lastMessageAt > input.range.end) continue;
    const revision = conversationReviewRevision(channel, data);
    const marker = markers.get(reviewThreadId(channel, conversationId));
    const currentMarker = marker?.version === REVIEW_VERSION && marker.sourceRevision === revision ? marker : null;
    const rawOwner = data.ownerLocked === true ? data.ownerModerator || data.assignedModerator : data.assignedModerator;
    const owner = typeof rawOwner === 'string' && names.has(rawOwner) ? rawOwner : null;
    // A stale participant list belongs to the old revision, never the current owner.
    // Retain actual historical senders so their unfinished re-evaluation remains visible.
    const historical = marker?.moderatorIds.filter(uid => names.has(uid)) ?? [];
    const participants = currentMarker ? currentMarker.moderatorIds.filter(uid => names.has(uid)) : historical;
    const ids = [...new Set(currentMarker ? participants : [...participants, ...(owner ? [owner] : [])])];
    const scopedIds: Array<string | null> = input.moderator ? ids.filter(uid => uid === input.moderator) : ids.length ? ids : [null];
    if (!scopedIds.length) continue;
    const threadStatuses: ReviewStatus[] = [];
    for (const uid of scopedIds) {
      const review = reviews.get(reviewDocumentId(channel, conversationId, uid));
      const current = !!currentMarker && review?.version === REVIEW_VERSION && review.sourceRevision === revision;
      let status: ReviewStatus = current && isStatus(review?.status) ? review!.status : 'pending';
      if (!current && currentMarker && isStatus(currentMarker.status) && currentMarker.status !== 'scored') status = currentMarker.status;
      if (input.now - lastMessageAt < quietHoursMs) status = 'pending';
      if (!currentMarker && !uid) status = 'unattributed';
      let total: number | null = null;
      if (status === 'scored' && review) {
        total = validCriteria(review) ? computeQualityTotal(review.criteria, review.weights ?? snapshot.weights) : null;
        if (total === null || review.attribution !== 'message_sender' || review.transcriptTruncated) status = 'insufficient';
      }
      const row: QualityReviewRow = {
        id: reviewDocumentId(channel, conversationId, uid), conversationId, channel, moderatorId: uid,
        moderatorName: uid ? names.get(uid) || review?.moderatorName || uid : 'غير منسوب لموظف',
        status, total: status === 'scored' ? total : null,
        weightedTotal: status === 'scored' && typeof review?.total === 'number' && Number.isFinite(review.total) ? review.total : null,
        sold: current ? review?.sold === true : null, clientIntent: current ? review?.clientIntent ?? null : null,
        summary: current && review?.summary ? review.summary : explanations[status],
        reason: status === 'scored' ? '' : current && review?.reason ? review.reason : explanations[status],
        criteria: status === 'scored' ? review?.criteria ?? null : null,
        medianReplyMinutes: current ? review?.medianReplyMinutes ?? null : null,
        messageCount: current ? review?.messageCount ?? 0 : Number(data.messageCount) || 0,
        createdAt: current ? reviewDateMs(review?.createdAt) : 0,
        evaluatedAt: current ? reviewDateMs(review?.evaluatedAt) : 0,
        sourceLastMessageAt: lastMessageAt, transcriptTruncated: current ? review?.transcriptTruncated === true : false,
      };
      rows.push(row); threadStatuses.push(status);
      if (uid) { const list = perModerator.get(uid) ?? []; list.push(row); perModerator.set(uid, list); }
    }
    // One conversation in the global denominator, even when two employees worked it.
    // A partial assessment remains pending rather than pretending full coverage.
    const status = threadStatuses.includes('pending') ? 'pending' : threadStatuses.includes('failed') ? 'failed'
      : threadStatuses.includes('unanswered') ? 'unanswered' : threadStatuses.includes('insufficient') ? 'insufficient'
        : threadStatuses.includes('unattributed') ? 'unattributed' : threadStatuses.includes('scored') ? 'scored' : 'automated';
    addCoverage(coverage, status);
  }
  // Include staff with no graded conversations; absence of an AI grade is not absence of work.
  const roster = input.moderator ? snapshot.staff.filter(staff => staff.uid === input.moderator) : snapshot.staff;
  for (const staff of roster) if (!perModerator.has(staff.uid)) perModerator.set(staff.uid, []);
  const trendMid = input.now - 7 * 86_400_000;
  const trendFrom = input.now - 14 * 86_400_000;
  const rollups: QualityModeratorRollup[] = [...perModerator].map(([moderatorId, assigned]) => {
    const moderatorCoverage = emptyReviewCoverage();
    assigned.forEach(row => addCoverage(moderatorCoverage, row.status));
    const recent = summary(assigned.filter(row => row.sourceLastMessageAt >= trendMid));
    const older = summary(assigned.filter(row => row.sourceLastMessageAt >= trendFrom && row.sourceLastMessageAt < trendMid));
    return { moderatorId, moderatorName: names.get(moderatorId) ?? moderatorId, ...summary(assigned), coverage: moderatorCoverage,
      trend: recent.avg !== null && older.avg !== null ? recent.avg - older.avg : null };
  }).sort((a, b) => b.coverage.total - a.coverage.total || a.moderatorName.localeCompare(b.moderatorName));
  rows.sort((a, b) => b.sourceLastMessageAt - a.sourceLastMessageAt || a.id.localeCompare(b.id));
  const totalPages = Math.max(1, Math.ceil(rows.length / input.pageSize));
  const page = Math.min(totalPages, Math.max(1, input.page));
  return { days: input.days, scope: input.scope, weights: snapshot.weights, coverage, overall: summary(rows), rollups,
    scores: rows.slice((page - 1) * input.pageSize, page * input.pageSize), rowsTotal: rows.length,
    page, pageSize: input.pageSize, totalPages, hasMore: page < totalPages, generatedAt: input.now, range: input.range };
}
