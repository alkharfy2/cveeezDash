import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';
import { getShiftConfig } from '@/lib/shift-service';
import { computeDailyAttendance, type ActivityRow } from '@/lib/attendance-compute';
import type { WeekSchedule } from '@/lib/shift-types';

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

const LOW_ADHERENCE_THRESHOLD = 70;

/**
 * Daily summary push for admins: lists moderators with adherence < 70%
 * for the previous calendar day. Runs once a day.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const config = await getShiftConfig();

    // Look at yesterday (server's "today minus 1")
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayEnd = new Date(today.getTime() - 1);

    const usersSnap = await db.collection('users')
      .where('isActive', '==', true)
      .get();
    const moderators: { uid: string; name: string; schedule?: WeekSchedule }[] = [];
    usersSnap.forEach((d) => {
      const data = d.data() as { uid?: string; name?: string; email?: string; role?: string; shiftSchedule?: WeekSchedule };
      if (data.role === 'moderator' || data.role === 'team_leader' || data.role === 'moderator_manager') {
        moderators.push({
          uid: data.uid || d.id,
          name: data.name || data.email || 'مشرف',
          schedule: data.shiftSchedule,
        });
      }
    });
    if (moderators.length === 0) {
      return NextResponse.json({ ok: true, reason: 'no-moderators' });
    }

    const actsSnap = await db.collection('activities')
      .where('createdAt', '>=', Timestamp.fromDate(yesterday))
      .where('createdAt', '<=', Timestamp.fromDate(yesterdayEnd))
      .where('entityType', '==', 'conversation')
      .get();
    const activities: ActivityRow[] = [];
    actsSnap.forEach((d) => {
      const data = d.data() as { type?: string; userId?: string; createdAt?: { toMillis?: () => number } };
      if (!data.userId || !data.type || !data.createdAt?.toMillis) return;
      activities.push({
        type: data.type,
        userId: data.userId,
        createdAtMs: data.createdAt.toMillis(),
        entityType: 'conversation',
      });
    });

    const lowAdherence: { name: string; percent: number }[] = [];
    for (const m of moderators) {
      const day = computeDailyAttendance({
        uid: m.uid,
        date: yesterday,
        activities,
        config,
        schedule: m.schedule,
      });
      const scheduledShifts = day.shifts.filter((s) => s.scheduled);
      if (scheduledShifts.length === 0) continue;
      const scheduledMin = scheduledShifts.reduce((s, x) => s + x.scheduledMinutes, 0);
      const activeMin = scheduledShifts.reduce((s, x) => s + x.activeMinutes, 0);
      if (scheduledMin === 0) continue;
      const percent = Math.min(100, Math.round((activeMin / scheduledMin) * 100));
      if (percent < LOW_ADHERENCE_THRESHOLD) {
        lowAdherence.push({ name: m.name, percent });
      }
    }

    if (lowAdherence.length === 0) {
      return NextResponse.json({ ok: true, lowAdherenceCount: 0 });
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

    return NextResponse.json({ ok: true, lowAdherenceCount: lowAdherence.length });
  } catch (err) {
    console.error('[attendance-summary] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
