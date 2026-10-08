// Live moderators board data — server-side aggregation via Admin SDK.
//
// Why a route instead of client Firestore reads:
//  • `moderator_presence` rules only expose a moderator's own doc to non-admins,
//    so the board could never be shown "to everyone" from the browser.
//  • Shared live queries read today's activities once, then receive changes.
//    Minute polling serves those cached changes to all viewers on this process.
//  • The Admin SDK bypasses the (currently missing) `activities` rule, so the
//    board works even before the rules redeploy lands.
import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessStartOfDayMs } from '@/lib/tz';
import { computeModeratorDay, ENGAGEMENT_TYPES, type SessionActivity } from '@/lib/moderator-sessions';
import { SharedQueryCache } from '@/lib/server/shared-query-cache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TRACKED_ROLES = new Set(['moderator', 'team_leader', 'moderator_manager']);

interface TrackedUser { uid: string; name: string; email: string; role: string }

// ── Process-memory caches (survive across requests on a warm instance) ──────
let usersCache: { at: number; list: TrackedUser[] } | null = null;
const USERS_TTL_MS = 5 * 60_000;

let snapshotCache: { at: number; payload: unknown } | null = null;
let inflightSnapshot: Promise<unknown> | null = null;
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
    const data = d.data() as { uid?: string; name?: string; email?: string; role?: string; isActive?: boolean };
    if (data.isActive === true && data.role && TRACKED_ROLES.has(data.role)) {
      list.push({
        uid: data.uid || d.id,
        name: data.name || data.email || 'مشرف',
        email: data.email || '',
        role: data.role,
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

async function buildSnapshot() {
  const db = getAdminDb();
  const dayStart = businessStartOfDayMs();

  const [users, presenceSnap, activitiesSnap] = await Promise.all([
    loadTrackedUsers(),
    presenceCache.read(),
    loadTodayActivities(db, dayStart),
  ]);

  const presenceByUid = new Map<string, Record<string, unknown>>();
  presenceSnap.forEach((data, id) => presenceByUid.set(id, data));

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

  const rows = users.map((u) => {
    const p = presenceByUid.get(u.uid) || {};
    const day = computeModeratorDay(actsByUid.get(u.uid) || []);
    return {
      uid: u.uid,
      name: (p.name as string) || u.name,
      email: u.email,
      role: u.role,
      lastHeartbeatMs: tsToMs(p.lastHeartbeatAt),
      tabVisible: !!p.tabVisible,
      currentPage: (p.currentPage as string) || '',
      isOnWhatsappPage: !!p.isOnWhatsappPage,
      scheduledShift: (p.scheduledShift as string) ?? null,
      isOnScheduledShift: !!p.isOnScheduledShift,
      activeConversationId: (p.activeConversationId as string) || null,
      sessionStartedMs: tsToMs(p.sessionStartedAt),
      day,
    };
  });

  return { rows, dayStartMs: dayStart, generatedAt: Date.now() };
}

/**
 * Returns a fresh-enough snapshot, coalescing concurrent cache-misses onto a
 * single in-flight build so a burst of viewers can't each trigger their own
 * (expensive) Firestore reads.
 */
async function getSnapshot(): Promise<unknown> {
  const dayStart = businessStartOfDayMs();
  if (snapshotCache && activitiesCache?.dayStart === dayStart
    && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache.payload;
  if (inflightSnapshot) return inflightSnapshot;
  inflightSnapshot = buildSnapshot()
    .then((payload) => { snapshotCache = { at: Date.now(), payload }; return payload; })
    .finally(() => { inflightSnapshot = null; });
  return inflightSnapshot;
}

export async function GET(request: Request) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;

  try {
    const payload = await getSnapshot();
    return NextResponse.json({ ok: true, ...(payload as object) });
  } catch (err) {
    console.error('[moderators/live] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
