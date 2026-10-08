import type { Query, Timestamp } from 'firebase-admin/firestore';

/** Keep archived unread counters out of the handoff read, while retaining buyers. */
export function ownershipHandoffQuery(collection: Query, activeCutoff: Timestamp): Query {
  return collection
    .where('unreadCount', '>', 0)
    .where('lastMessageAt', '>=', activeCutoff)
    // The date range must lead the composite index: old unread counters should
    // not be scanned as index entries either. Oldest eligible conversations go first.
    .orderBy('lastMessageAt', 'asc')
    .orderBy('unreadCount', 'asc');
}

/** Already-offline records need no write and must not be read every minute. */
export function stalePresenceQuery(collection: Query, offlineCutoff: Timestamp): Query {
  return collection
    .where('status', 'in', ['online', 'away'])
    .where('lastHeartbeatAt', '<', offlineCutoff);
}

/** Disjoint from stalePresenceQuery, so an offline write cannot be overwritten by away. */
export function awayPresenceQuery(collection: Query, offlineCutoff: Timestamp, awayCutoff: Timestamp): Query {
  return collection
    .where('status', '==', 'online')
    .where('lastHeartbeatAt', '>=', offlineCutoff)
    .where('lastHeartbeatAt', '<', awayCutoff);
}
