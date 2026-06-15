// Attendance history API — per-day present/absent roster and period aggregates.
// Server-side via Admin SDK so it's visible to all staff without loosening
// `activities`/`moderator_presence` rules, and so a completed day can be frozen
// into a durable snapshot (attendance_daily/{date}) that survives later edits or
// logging gaps.
import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getShiftConfig } from '@/lib/shift-service';
import {
  businessYmd, businessStartOfDayMsForYmd, businessWeekday, businessYmdRange,
} from '@/lib/tz';
import {
  buildDayRoster, buildRangeAggregate, summarizeRoster,
  type ModeratorRef, type DayPosition,
} from '@/lib/attendance-daily';
import { readDailySnapshot, writeDailySnapshot, applyOverrides } from '@/lib/attendance-snapshot';
import type { ActivityRow } from '@/lib/attendance-compute';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TRACKED_ROLES = new Set(['moderator', 'team_leader', 'moderator_manager']);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 92;
const HOUR_MS = 3_600_000;

let modsCache: { at: number; list: ModeratorRef[] } | null = null;
const MODS_TTL_MS = 5 * 60_000;

function tsToMs(ts: unknown): number {
  if (!ts) return 0;
  const t = ts as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}

async function loadModerators(): Promise<ModeratorRef[]> {
  if (modsCache && Date.now() - modsCache.at < MODS_TTL_MS) return modsCache.list;
  const snap = await getAdminDb().collection('users').where('isActive', '==', true).get();
  const list: ModeratorRef[] = [];
  snap.forEach((d) => {
    const data = d.data() as { uid?: string; name?: string; email?: string; role?: string; shiftSchedule?: ModeratorRef['shiftSchedule'] };
    if (data.role && TRACKED_ROLES.has(data.role)) {
      list.push({
        uid: data.uid || d.id,
        name: data.name || data.email || 'مشرف',
        role: data.role,
        shiftSchedule: data.shiftSchedule,
      });
    }
  });
  modsCache = { at: Date.now(), list };
  return list;
}

async function loadActivities(sinceMs: number, untilMs: number): Promise<ActivityRow[]> {
  const db = getAdminDb();
  const since = new Date(sinceMs);
  const until = new Date(untilMs);
  let snap;
  try {
    snap = await db.collection('activities')
      .where('entityType', '==', 'conversation')
      .where('createdAt', '>=', since)
      .where('createdAt', '<', until)
      .get();
  } catch {
    snap = await db.collection('activities')
      .where('createdAt', '>=', since)
      .where('createdAt', '<', until)
      .get();
  }
  const rows: ActivityRow[] = [];
  snap.forEach((d) => {
    const data = d.data() as { type?: string; userId?: string; entityType?: string; createdAt?: unknown };
    if (!data.userId || !data.type || data.entityType !== 'conversation') return;
    const ms = tsToMs(data.createdAt);
    if (ms <= 0) return;
    rows.push({ type: data.type, userId: data.userId, createdAtMs: ms, entityType: 'conversation' });
  });
  return rows;
}

async function handleDay(ymd: string) {
  const todayYmd = businessYmd();
  const isPast = ymd < todayYmd;
  const config = await getShiftConfig();

  // Always read the doc — it carries admin overrides (and, for past days, the
  // frozen roster).
  const doc = await readDailySnapshot(ymd);

  let roster;
  let fromSnapshot = false;
  if (isPast && doc?.roster?.length) {
    roster = doc.roster;
    fromSnapshot = true;
  } else {
    const dayStartMs = businessStartOfDayMsForYmd(ymd);
    const position: DayPosition = { dayStartMs, weekday: businessWeekday(dayStartMs + 12 * HOUR_MS) };
    const [moderators, activities] = await Promise.all([
      loadModerators(),
      loadActivities(dayStartMs, dayStartMs + 24 * HOUR_MS),
    ]);
    roster = buildDayRoster({ moderators, activities, config, position });
    if (isPast) await writeDailySnapshot(ymd, roster); // backfill the archive on first view
  }

  roster = applyOverrides(roster, doc?.overrides);
  return {
    mode: 'day' as const,
    date: ymd,
    fromSnapshot,
    roster,
    summary: summarizeRoster(roster),
    generatedAt: Date.now(),
  };
}

async function handleRange(fromYmd: string, toYmd: string) {
  const ymds = businessYmdRange(fromYmd, toYmd).slice(0, MAX_RANGE_DAYS);
  if (ymds.length === 0) return { mode: 'range' as const, from: fromYmd, to: toYmd, rows: [], generatedAt: Date.now() };
  const config = await getShiftConfig();
  const positions: DayPosition[] = ymds.map((y) => {
    const dayStartMs = businessStartOfDayMsForYmd(y);
    return { dayStartMs, weekday: businessWeekday(dayStartMs + 12 * HOUR_MS) };
  });
  const windowStart = positions[0].dayStartMs;
  const windowEnd = positions[positions.length - 1].dayStartMs + 24 * HOUR_MS;
  const [moderators, activities] = await Promise.all([
    loadModerators(),
    loadActivities(windowStart, windowEnd),
  ]);
  const rows = buildRangeAggregate({ moderators, activities, config, positions });
  return { mode: 'range' as const, from: ymds[0], to: ymds[ymds.length - 1], rows, generatedAt: Date.now() };
}

export async function GET(request: Request) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;

  try {
    const url = new URL(request.url);
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');

    if (from && to) {
      if (!YMD_RE.test(from) || !YMD_RE.test(to)) {
        return NextResponse.json({ error: 'bad_range' }, { status: 400 });
      }
      const [lo, hi] = from <= to ? [from, to] : [to, from];
      return NextResponse.json({ ok: true, ...(await handleRange(lo, hi)) });
    }

    const date = url.searchParams.get('date') || businessYmd();
    if (!YMD_RE.test(date)) return NextResponse.json({ error: 'bad_date' }, { status: 400 });
    // Never report on a future day.
    const ymd = date > businessYmd() ? businessYmd() : date;
    return NextResponse.json({ ok: true, ...(await handleDay(ymd)) });
  } catch (err) {
    console.error('[moderators/attendance] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
