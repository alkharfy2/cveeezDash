import type { Firestore, Query } from 'firebase-admin/firestore';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { SharedQueryCache } from './shared-query-cache';
import { mergeWeights } from '../quality/score-model';
import {
  REVIEW_CHANNELS, REVIEW_SOURCES, REVIEW_COLLECTION, REVIEW_COVERAGE_COLLECTION,
  type ConversationReviewCoverageDoc, type ConversationReviewDoc,
} from '../quality/review-contract';
import type { ReviewSnapshot, ReviewStaff } from '../quality/review-summary';

function live<T>(query: () => Query, convert: (id: string, data: Record<string, unknown>) => T) {
  return new SharedQueryCache<T>({ subscribe: (receive, fail) => query().onSnapshot(snapshot => {
    receive(snapshot.docChanges().map(change => ({ id: change.doc.id, type: change.type,
      value: change.type === 'removed' ? undefined : convert(change.doc.id, change.doc.data()),
    })));
  }, fail) });
}

/** A single warm snapshot serves every authorized viewer and filter; never cap the denominator. */
export function createQualityReviewStore(db: Firestore, start: number, end: number) {
  const range = (collection: string, field: string) => db.collection(collection)
    .where(field, '>=', Timestamp.fromMillis(start)).where(field, '<=', Timestamp.fromMillis(end));
  const conversations = REVIEW_CHANNELS.map(channel => live(() => range(REVIEW_SOURCES[channel].conversations, 'lastMessageAt'),
    (conversationId, data) => ({ channel, conversationId, data })));
  const reviews = live(() => range(REVIEW_COLLECTION, 'sourceLastMessageAt'), (_, data) => data as unknown as ConversationReviewDoc);
  const coverage = live(() => range(REVIEW_COVERAGE_COLLECTION, 'sourceLastMessageAt'), (_, data) => data as unknown as ConversationReviewCoverageDoc);
  const staff = live(() => db.collection('users').where('role', 'in',
    ['admin', 'moderator', 'team_leader', 'moderator_manager', 'designer', 'designer_manager']), (id, data): ReviewStaff => ({
    uid: String(data.uid || id), name: String(data.name || data.email || id),
  }));
  const settings = live(() => db.collection('conversation_score_settings').where(FieldPath.documentId(), '==', 'config'), (_, data) => data);
  const caches = [...conversations, reviews, coverage, staff, settings];
  return {
    async read(): Promise<ReviewSnapshot> {
      const [threads, scores, markers, people, config] = await Promise.all([
        Promise.all(conversations.map(cache => cache.read())), reviews.read(), coverage.read(), staff.read(), settings.read(),
      ]);
      return { conversations: threads.flatMap(map => [...map.values()]), reviews: [...scores.values()],
        coverage: [...markers.values()], staff: [...people.values()], weights: mergeWeights([...config.values()][0]) };
    },
    dispose() { caches.forEach(cache => cache.dispose()); },
  };
}
