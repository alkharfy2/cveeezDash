import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { computeQualityTotal, DEFAULT_WEIGHTS, SCORE_CRITERIA } from '../quality/score-model';
import { buildQualityResponse, type ReviewInventoryItem, type ReviewSnapshot } from '../quality/review-summary';
import {
  conversationReviewRevision, REVIEW_CHANNELS, REVIEW_SOURCES, reviewDocumentId,
  type ConversationReviewCoverageDoc, type ConversationReviewDoc, type ReviewStatus,
} from '../quality/review-contract';
import { createQualityReviewStore } from '../server/quality-review-store';

const now = Date.UTC(2026, 9, 6, 12);
const last = now - 24 * 60 * 60_000;
const staff = [{ uid: 'a', name: 'أ' }, { uid: 'b', name: 'ب' }, { uid: 'idle', name: 'بدون نشاط' }];
const input = { days: 14, scope: 'all' as const, page: 1, pageSize: 50, now,
  range: { start: now - 14 * 86_400_000, end: now } };
const conversation = (id: string, channel: ReviewInventoryItem['channel'] = 'official', owner = 'a'): ReviewInventoryItem => ({
  conversationId: id, channel, data: { lastMessageAt: last, updatedAt: last, messageCount: 5, assignedModerator: owner },
});
const snapshot = (): ReviewSnapshot => ({ conversations: [], reviews: [], coverage: [], staff, weights: DEFAULT_WEIGHTS });
function addReview(source: ReviewSnapshot, thread: ReviewInventoryItem, uid: string | null, status: ReviewStatus, score = 10) {
  const revision = conversationReviewRevision(thread.channel, thread.data);
  const criteria = Object.fromEntries(SCORE_CRITERIA.map(key => [key, { score, evidence: 'رسالة حقيقية', note: 'ملاحظة' }])) as ConversationReviewDoc['criteria'];
  const review: ConversationReviewDoc = { version: 3, conversationId: thread.conversationId, channel: thread.channel,
    moderatorId: uid, moderatorName: uid || 'غير منسوب', status, criteria: status === 'scored' ? criteria : null,
    total: status === 'scored' ? 100 : null, qualityTotal: status === 'scored' ? score * 5 : null, sold: false,
    clientIntent: 'warm', summary: 'مراجعة', messageCount: 5, medianReplyMinutes: 0.5, sourceRevision: revision,
    sourceLastMessageAt: last, createdAt: now, evaluatedAt: now, attribution: uid ? 'message_sender' : 'unknown', transcriptTruncated: false,
  };
  source.reviews.push(review);
  let marker = source.coverage.find(item => item.channel === thread.channel && item.conversationId === thread.conversationId);
  if (!marker) { marker = { version: 3, conversationId: thread.conversationId, channel: thread.channel, sourceRevision: revision,
    sourceLastMessageAt: last, evaluatedAt: now, moderatorIds: [], status } satisfies ConversationReviewCoverageDoc; source.coverage.push(marker); }
  if (uid && !marker.moderatorIds.includes(uid)) marker.moderatorIds.push(uid);
  return review;
}
let checks = 0;
const check = (name: string, test: () => void) => { test(); checks++; console.log(`  ✓ ${name}`); };

check('Every outcome and channel is in inventory, including no grade and no assigned employee', () => {
  const data = snapshot();
  for (const [index, channel] of REVIEW_CHANNELS.entries()) data.conversations.push(conversation(String(index), channel));
  data.conversations.push(conversation('unknown', 'official', 'AI'));
  addReview(data, data.conversations[0], 'a', 'scored');
  addReview(data, data.conversations[1], 'a', 'unanswered');
  addReview(data, data.conversations[2], 'a', 'insufficient');
  const result = buildQualityResponse(data, input);
  assert.equal(result.coverage.total, 5); assert.equal(result.coverage.scored, 1);
  assert.equal(result.coverage.unanswered, 1); assert.equal(result.coverage.insufficient, 1);
  assert.equal(result.coverage.pending, 1); assert.equal(result.coverage.unattributed, 1);
  assert.equal(result.overall.avg, 50); assert.equal(result.scores.find(row => row.status === 'pending')?.sold, null);
  assert.equal(result.rollups.find(row => row.moderatorId === 'idle')?.avg, null);
});
check('Only the actual participant is credited after transfer; global denominator deduplicates employees', () => {
  const data = snapshot(), thread = conversation('transfer', 'gateway', 'b'); data.conversations.push(thread);
  addReview(data, thread, 'a', 'scored', 18);
  const result = buildQualityResponse(data, input);
  assert.equal(result.scores.length, 1); assert.equal(result.scores[0].moderatorId, 'a');
  assert.equal(result.rollups.find(row => row.moderatorId === 'b')?.count, 0);
  addReview(data, thread, 'b', 'scored', 10);
  const two = buildQualityResponse(data, input);
  assert.equal(two.coverage.total, 1); assert.equal(two.overall.count, 2); assert.equal(two.overall.avg, 70);
  const self = buildQualityResponse(data, { ...input, scope: 'self', moderator: 'a' });
  assert.equal(self.scores.length, 1); assert.deepEqual(self.rollups.map(row => row.moderatorId), ['a']);
});
check('Changed activity/account owner cannot reuse stale scores or purchase claims', () => {
  const data = snapshot(), thread = conversation('changed'); data.conversations.push(thread);
  const review = addReview(data, thread, 'a', 'scored', 20); review.sold = true;
  thread.data.messageCount = 6;
  const result = buildQualityResponse(data, input);
  assert.equal(result.overall.avg, null); assert.equal(result.coverage.pending, 1);
  assert.equal(result.scores[0].criteria, null); assert.equal(result.scores[0].sold, null);
});
check('No silent 2000/400-row truncation: averages cover every review, pages cover all rows', () => {
  const data = snapshot();
  for (let i = 0; i < 2101; i++) { const thread = conversation(String(i)); data.conversations.push(thread); addReview(data, thread, 'a', 'scored', i < 50 ? 20 : 0); }
  const result = buildQualityResponse(data, input);
  assert.equal(result.rowsTotal, 2101); assert.equal(result.scores.length, 50); assert.equal(result.overall.count, 2101);
  assert.equal(result.overall.avg, 2); assert.equal(result.totalPages, 43);
  assert.equal(buildQualityResponse(data, { ...input, page: 43 }).scores.length, 1);
});
check('Truncated, wrongly attributed, or malformed numeric evidence is not published as a grade', () => {
  for (const mutation of ['truncated', 'owner', 'nan'] as const) {
    const data = snapshot(), thread = conversation(mutation); data.conversations.push(thread);
    const review = addReview(data, thread, 'a', 'scored', 20);
    if (mutation === 'truncated') review.transcriptTruncated = true;
    else if (mutation === 'owner') review.attribution = 'assigned_owner';
    else review.criteria!.discovery.score = NaN;
    const result = buildQualityResponse(data, input);
    assert.equal(result.overall.avg, null); assert.equal(result.coverage.insufficient, 1);
  }
});
check('Unavailable criteria are excluded, and buying never changes conversation skill', () => {
  const partial = { discovery: { score: null, applicable: false }, responsiveness: { score: 10 } };
  assert.equal(computeQualityTotal(partial, DEFAULT_WEIGHTS), 50);
  assert.equal(computeQualityTotal(partial, { ...DEFAULT_WEIGHTS, outcome: 10 }), 50);
  assert.equal(computeQualityTotal(null), null);
  assert.notEqual(reviewDocumentId('official', 'a__b', 'c'), reviewDocumentId('official', 'a', 'b__c'));
  assert.notEqual(reviewDocumentId('official', 'a__uid_b', 'c'), reviewDocumentId('official', 'a', 'b__uid_c'));
});

// Fake subscriptions validate the real store boundary, without credentials or live reads.
const listeners = new Map<string, { receive: (snapshot: unknown) => void; fail: (error: Error) => void }>();
let starts = 0;
const fakeDb = { collection(name: string) {
  const query = { where() { return query; }, onSnapshot(receive: (snapshot: unknown) => void, fail: (error: Error) => void) {
    starts++; listeners.set(name, { receive, fail }); return () => listeners.delete(name);
  } }; return query;
} } as unknown as Firestore;
const store = createQualityReviewStore(fakeDb, input.range.start, input.range.end);
async function testStore() {
const one = store.read(), two = store.read();
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(starts, 8, 'four channels and reviews/coverage/staff/settings each subscribe once');
for (const { receive } of listeners.values()) receive({ docChanges: () => [] });
await Promise.all([one, two]);
assert.equal((await store.read()).conversations.length, 0);
assert.equal(starts, 8, 'later viewers never rescan all sources');
listeners.get(REVIEW_SOURCES.sales.conversations)!.fail(new Error('source unavailable'));
const failedRead = store.read();
await new Promise(resolve => setTimeout(resolve, 0));
listeners.get(REVIEW_SOURCES.sales.conversations)!.fail(new Error('source unavailable'));
await assert.rejects(failedRead, /source unavailable/, 'failure cannot become a fabricated empty successful report');
store.dispose(); checks++;
console.log(`  ✓ Shared subscriptions coalesce viewers and refuse a false zero on source failure`);
console.log(`${checks} quality summary/store checks passed`);
}
testStore().catch(error => { console.error(error); process.exitCode = 1; });
