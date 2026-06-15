// Server-side durable storage for the daily attendance roster (Admin SDK).
// One doc per Cairo day at `attendance_daily/{YYYY-MM-DD}` holding the computed
// roster plus an admin-override map. Shared by the attendance API (read +
// write-through) and the daily cron (proactive snapshot).
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from './firebase-admin';
import { BUSINESS_TZ } from './tz';
import type { AttendanceStatus, DayRosterRow } from './attendance-daily';

export interface AttendanceOverride {
  status: AttendanceStatus;
  note?: string;
  byName?: string;
  atMs?: number;
}

export interface DailySnapshot {
  date: string;
  generatedAt: number;
  tz: string;
  roster: DayRosterRow[];
  overrides?: Record<string, AttendanceOverride>;
}

const COLLECTION = 'attendance_daily';

export async function readDailySnapshot(ymd: string): Promise<DailySnapshot | null> {
  const snap = await getAdminDb().collection(COLLECTION).doc(ymd).get();
  if (!snap.exists) return null;
  return snap.data() as DailySnapshot;
}

/**
 * Persist (or refresh) the computed roster for a day. Uses merge so an existing
 * `overrides` map is preserved. Strips per-row override fields — overrides live
 * only in the doc-level map (source of truth).
 */
export async function writeDailySnapshot(ymd: string, roster: DayRosterRow[]): Promise<void> {
  const clean = roster.map((r) => ({ ...r, override: null }));
  await getAdminDb().collection(COLLECTION).doc(ymd).set({
    date: ymd,
    generatedAt: Date.now(),
    tz: BUSINESS_TZ,
    roster: clean,
  }, { merge: true });
}

/** Merge a doc's override map onto its roster rows (override === null when none). */
export function applyOverrides(roster: DayRosterRow[], overrides?: Record<string, AttendanceOverride>): DayRosterRow[] {
  if (!overrides) return roster.map((r) => ({ ...r, override: null }));
  return roster.map((r) => ({ ...r, override: overrides[r.uid] ?? null }));
}

/** Set/clear an admin override for one moderator on one day. */
export async function setOverride(ymd: string, uid: string, override: AttendanceOverride | null): Promise<void> {
  const ref = getAdminDb().collection(COLLECTION).doc(ymd);
  if (override === null) {
    // Truly remove the nested key (not store null) so the override map only ever
    // holds active overrides.
    await ref.set({ overrides: { [uid]: FieldValue.delete() } }, { merge: true });
    return;
  }
  await ref.set({ overrides: { [uid]: override } }, { merge: true });
}
