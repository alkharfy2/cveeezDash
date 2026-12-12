import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';
import { getShiftConfig } from '@/lib/shift-service';
import { buildDayRoster, type ModeratorRef, type DayPosition } from '@/lib/attendance-daily';
import { writeDailySnapshot } from '@/lib/attendance-snapshot';
import { businessYmd, businessStartOfDayMsForYmd, businessWeekday } from '@/lib/tz';
import type { ActivityRow } from '@/lib/attendance-compute';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

const TRACKED_ROLES = new Set(['moderator', 'team_leader', 'moderator_manager']);
const LOW_ADHERENCE_THRESHOLD = 70;
const HOUR_MS = 3_600_000;

function tsToMs(ts: unknown): number {
  if (!ts) return 0;
  const t = ts as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}

/**
 * Once a day: freeze yesterday's attendance roster into attendance_daily/{date}
 * (durable archive) and push admins a summary of moderators below 70% adherence.
 * Uses the timezone-correct roster builder (Cairo day boundaries).
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const config = await getShiftConfig();

    // Yesterday in Cairo: 1ms before today's Cairo start.
    const todayStartMs = businessStartOfDayMsForYmd(businessYmd());
    const yesterdayYmd = businessYmd(todayStartMs - 1);
    const dayStartMs = businessStartOfDayMsForYmd(yesterdayYmd);
    const position: DayPosition = { dayStartMs, weekday: businessWeekday(dayStartMs + 12 * HOUR_MS) };

    const usersSnap = await db.collection('users').where('isActive', '==', true).get();
    const moderators: ModeratorRef[] = [];
    usersSnap.forEach((d) => {
      const data = d.data() as { uid?: string; name?: string; email?: string; role?: string; shiftSchedule?: ModeratorRef['shiftSchedule'] };
      if (data.role && TRACKED_ROLES.has(data.role)) {
        moderators.push({ uid: data.uid || d.id, name: data.name || data.email || 'مشرف', role: data.role, shiftSchedule: data.shiftSchedule });
      }
    });
    if (moderators.length === 0) {
      return NextResponse.json({ ok: true, reason: 'no-moderators' });
    }

    const since = new Date(dayStartMs);
    const until = new Date(dayStartMs + 24 * HOUR_MS);
    let actsSnap;
    try {
      actsSnap = await db.collection('activities')
        .where('entityType', '==', 'conversation')
        .where('createdAt', '>=', since).where('createdAt', '<', until).get();
    } catch {
      actsSnap = await db.collection('activities')
        .where('createdAt', '>=', since).where('createdAt', '<', until).get();
    }
    const activities: ActivityRow[] = [];
    actsSnap.forEach((d) => {
      const data = d.data() as { type?: string; userId?: string; entityType?: string; createdAt?: unknown };
      if (!data.userId || !data.type || data.entityType !== 'conversation') return;
      const ms = tsToMs(data.createdAt);
      if (ms > 0) activities.push({ type: data.type, userId: data.userId, createdAtMs: ms, entityType: 'conversation' });
    });

    const roster = buildDayRoster({ moderators, activities, config, position });
    await writeDailySnapshot(yesterdayYmd, roster);

    const lowAdherence = roster
      .filter((r) => r.scheduledMinutes > 0 && r.adherence < LOW_ADHERENCE_THRESHOLD)
      .map((r) => ({ name: r.name, percent: r.adherence }));

    if (lowAdherence.length === 0) {
      return NextResponse.json({ ok: true, date: yesterdayYmd, archived: roster.length, lowAdherenceCount: 0 });
    }

    const top = lowAdherence
      .sort((a, b) => a.percent - b.percent)
      .slice(0, 5)
      .map((x) => `${x.name} (${x.percent}%)`)
      .join('، ');
    await sendPushToUsers({
      userIds: [],
      title: '📊 ملخص انضباط أمس',
      body: `${lowAdherence.length} مودريتور تحت 70%: ${top}`,
      event: 'moderator_adherence_low',
      includeAdmins: true,
    });

    return NextResponse.json({ ok: true, date: yesterdayYmd, archived: roster.length, lowAdherenceCount: lowAdherence.length });
  } catch (err) {
    console.error('[attendance-summary] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
