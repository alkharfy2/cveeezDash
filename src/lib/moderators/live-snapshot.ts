// Live moderators board data — server-side aggregation via Admin SDK.
//
// Why a route instead of client Firestore reads:
//  • `moderator_presence` rules only expose a moderator's own doc to non-admins,
//    so the board could never be shown "to everyone" from the browser.
//  • Shared live queries read today's activities once, then receive changes.
//    Minute polling serves those cached changes to all viewers on this process.
//  • The Admin SDK bypasses the (currently missing) `activities` rule, so the
//    board works even before the rules redeploy lands.
import { getAdminDb } from '../firebase-admin';
import { businessStartOfDayMs } from '../tz';
import { computeModeratorDay, ENGAGEMENT_TYPES, type SessionActivity } from '../moderator-sessions';
import { SharedQueryCache } from '../server/shared-query-cache';
import { getShiftConfig, getCurrentShiftSlot } from '../shift-service';
import type { WeekSchedule } from '../shift-types';

const TRACKED_ROLES = new Set(['moderator', 'team_leader', 'moderator_manager']);

interface TrackedUser { uid: string; name: string; email: string; role: string; shiftSchedule?: WeekSchedule }

// ── Process-memory caches (survive across requests on a warm instance) ──────
let usersCache: { at: number; list: TrackedUser[] } | null = null;
const USERS_TTL_MS = 5 * 60_000;

let snapshotCache: { at: number; payload: LiveModeratorsSnapshot } | null = null;
let inflightSnapshot: Promise<LiveModeratorsSnapshot> | null = null;
// Recomputing a response does not reread the day: the shared queries below only
// receive changed documents. The response cache also coalesces many viewers.
const SNAPSHOT_TTL_MS = 60_000;

type ActivityData = { type?: string; userId?: string; entityId?: string; entityType?: string; createdAt?: unknown };
let activitiesCache: { dayStart: number; query: SharedQueryCache<ActivityData> } | null = null;
const presenceCache = new SharedQueryCache<Record<string, unknown>>({
  subscribe(receive, fail) {
    return getAdminDb().collection('moderator_presence').onSnapshot((snap) => {
      receive(snap.docChanges().map((change) => ({
        id: change.doc.id, type: change.type,
        value: change.type === 'removed' ? undefined : change.doc.data(),
      })));
    }, fail);
  },
});

function tsToMs(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  const t = ts as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}

async function loadTrackedUsers(): Promise<TrackedUser[]> {
  if (usersCache && Date.now() - usersCache.at < USERS_TTL_MS) return usersCache.list;
  const db = getAdminDb();
  // Registered customers also live in users; never download them for a staff board.
  const snap = await db.collection('users').where('role', 'in', Array.from(TRACKED_ROLES)).get();
  const list: TrackedUser[] = [];
  snap.forEach((d) => {
    const data = d.data() as { uid?: string; name?: string; email?: string; role?: string; isActive?: boolean; shiftSchedule?: WeekSchedule };
    if (data.isActive === true && data.role && TRACKED_ROLES.has(data.role)) {
      list.push({
        uid: data.uid || d.id,
        name: data.name || data.email || 'مشرف',
        email: data.email || '',
        role: data.role,
        shiftSchedule: data.shiftSchedule,
      });
    }
  });
  usersCache = { at: Date.now(), list };
  return list;
}

/**
 * Today's engagement activities. Prefers the precise (entityType, createdAt)
 * composite index — far cheaper than scanning every activity type — but falls
 * back to the index-free single-field range if that index isn't deployed yet.
 */
async function loadTodayActivities(db: ReturnType<typeof getAdminDb>, dayStart: number) {
  if (activitiesCache?.dayStart === dayStart) return activitiesCache.query.read();
  activitiesCache?.query.dispose();
  const since = new Date(dayStart);
  // Explicit upper bound so a clock-skewed (future-dated) activity can't leak
  // into today's stats. In practice `now < until` anyway, so this rarely
  // excludes anything — it just makes "today" exact.
  // Cairo's DST transition days are 23/25 hours. The next calendar midnight,
  // rather than a fixed +24h, keeps late-night events on the correct day.
  const until = new Date(businessStartOfDayMs(dayStart + 36 * 60 * 60_000));
  const cache = new SharedQueryCache<ActivityData>({
    subscribe(receive, fail) {
      let unsubscribe: (() => void) | null = null;
      let closed = false;
      const range = db.collection('activities')
        .where('createdAt', '>=', since).where('createdAt', '<', until);
      const observe = (query: typeof range, allowFallback: boolean) => {
        unsubscribe = query.onSnapshot((snap) => {
          receive(snap.docChanges().map((change) => ({
            id: change.doc.id, type: change.type,
            value: change.type === 'removed' ? undefined : change.doc.data() as ActivityData,
          })));
        }, (error) => {
          if (closed) return;
          // Only missing-index errors fall back. Auth/network failures must not
          // silently become a broader query. The fallback is also shared/live.
          if (allowFallback && (error as Error & { code?: number }).code === 9) {
            unsubscribe?.();
            observe(range, false);
          } else fail(error);
        });
      };
      observe(range.where('entityType', '==', 'conversation'), true);
      return () => { closed = true; unsubscribe?.(); };
    },
  });
  activitiesCache = { dayStart, query: cache };
  return cache.read();
}

// Presence + names + scheduled-now, without today's activities: the Today screen needs only this,
// so it never wakes the (much larger) activities listener.
async function buildPresenceRows() {
  const [users, presenceSnap, config] = await Promise.all([
    loadTrackedUsers(),
    presenceCache.read(),
    getShiftConfig(),
  ]);

  const presenceByUid = new Map<string, Record<string, unknown>>();
  presenceSnap.forEach((data, id) => presenceByUid.set(id, data));

  // Scheduled-now comes from the user's schedule at this moment, not the last heartbeat:
  // someone who went offline during yesterday's shift is not «absent» today.
  const { day: weekday, shift } = getCurrentShiftSlot(config);
  return users.map((u) => {
    const isOnScheduledShift = !!(shift && u.shiftSchedule?.[weekday]?.[shift]);
    const p = presenceByUid.get(u.uid) || {};
    return {
      uid: u.uid,
      name: (p.name as string) || u.name,
      email: u.email,
      role: u.role,
      lastHeartbeatMs: tsToMs(p.lastHeartbeatAt),
      tabVisible: !!p.tabVisible,
      currentPage: (p.currentPage as string) || '',
      isOnWhatsappPage: !!p.isOnWhatsappPage,
      // Same meaning the heartbeat wrote: the current shift slot (the board adds «غير مجدول»).
      scheduledShift: shift ?? null,
      isOnScheduledShift,
      activeConversationId: (p.activeConversationId as string) || null,
      sessionStartedMs: tsToMs(p.sessionStartedAt),
    };
  });
}

export async function getLivePresenceSnapshot() {
  return { rows: await buildPresenceRows(), generatedAt: Date.now() };
}
export type LivePresenceSnapshot = Awaited<ReturnType<typeof getLivePresenceSnapshot>>;

async function buildSnapshot() {
  const db = getAdminDb();
  const dayStart = businessStartOfDayMs();

  const [presenceRows, activitiesSnap] = await Promise.all([
    buildPresenceRows(),
    loadTodayActivities(db, dayStart),
  ]);

  const actsByUid = new Map<string, SessionActivity[]>();
  activitiesSnap.forEach((data) => {
    if (!data.userId || !data.type) return;
    if (data.entityType !== 'conversation' && !ENGAGEMENT_TYPES.has(data.type)) return;
    const ts = tsToMs(data.createdAt);
    if (ts <= 0) return;
    const arr = actsByUid.get(data.userId) || [];
    arr.push({ type: data.type, entityId: data.entityId, ts });
    actsByUid.set(data.userId, arr);
  });

  const rows = presenceRows.map((row) => ({ ...row, day: computeModeratorDay(actsByUid.get(row.uid) || []) }));

  return { rows, dayStartMs: dayStart, generatedAt: Date.now() };
}

/**
 * Returns a fresh-enough snapshot, coalescing concurrent cache-misses onto a
 * single in-flight build so a burst of viewers can't each trigger their own
 * (expensive) Firestore reads.
 */
export async function getLiveModeratorsSnapshot(): Promise<LiveModeratorsSnapshot> {
  const dayStart = businessStartOfDayMs();
  if (snapshotCache && activitiesCache?.dayStart === dayStart
    && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache.payload;
  if (inflightSnapshot) return inflightSnapshot;
  inflightSnapshot = buildSnapshot()
    .then((payload) => { snapshotCache = { at: Date.now(), payload }; return payload; })
    .finally(() => { inflightSnapshot = null; });
  return inflightSnapshot;
}

export type LiveModeratorsSnapshot = Awaited<ReturnType<typeof buildSnapshot>>;
