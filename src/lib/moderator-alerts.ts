import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { sendPushToUsers } from './push-fcm';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from './shift-service';
import { SHIFT_LABELS_AR } from './shift-types';
import { isActiveUser } from './users';

const OFFLINE_THRESHOLD_MS = 90_000;
const LATE_LOGIN_GRACE_MIN = 15;

/**
 * Throttle: skip the same alert if it fired in the last N minutes.
 * Stored at `alert_throttle/{key}` with `firedAt`.
 */
async function shouldFire(key: string, minMinutesBetween: number): Promise<boolean> {
  if (getApps().length === 0) return false;
  try {
    const db = getFirestore();
    const ref = db.collection('alert_throttle').doc(key);
    const snap = await ref.get();
    const now = Timestamp.now();
    if (snap.exists) {
      const last = (snap.data()?.firedAt as Timestamp | undefined)?.toMillis() ?? 0;
      if (Date.now() - last < minMinutesBetween * 60_000) return false;
    }
    await ref.set({ firedAt: now, key });
    return true;
  } catch {
    return false;
  }
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Checks the current shift for coverage and fires `moderator_coverage_gap`
 * if there are scheduled moderators but none are actively online.
 * Throttled to once every 30 minutes per (date, shift).
 */
export async function checkAndAlertCoverage(): Promise<{ alerted: boolean; reason?: string }> {
  if (getApps().length === 0) return { alerted: false, reason: 'no-firebase' };
  const config = await getShiftConfig();
  const { day, shift } = getCurrentShiftSlot(config);
  if (!shift) return { alerted: false, reason: 'no-active-shift' };

  const scheduled = await getOnShiftModerators(day, shift);
  if (scheduled.length === 0) {
    // Nobody scheduled — no alert (it's a deliberate gap in the schedule).
    return { alerted: false, reason: 'nobody-scheduled' };
  }

  const db = getFirestore();
  const now = Date.now();
  const presSnap = await db.collection('moderator_presence').limit(500).get();
  const onlineScheduledUids: string[] = [];
  presSnap.forEach((d) => {
    const data = d.data();
    const uid = data.uid || d.id;
    if (!scheduled.includes(uid)) return;
    const last = data.lastHeartbeatAt?.toMillis?.() ?? 0;
    if (now - last <= OFFLINE_THRESHOLD_MS && data.tabVisible) {
      onlineScheduledUids.push(uid);
    }
  });

  if (onlineScheduledUids.length > 0) {
    return { alerted: false, reason: 'has-online-coverage' };
  }

  const throttleKey = `coverage_${todayKey()}_${shift}`;
  const fire = await shouldFire(throttleKey, 30);
  if (!fire) return { alerted: false, reason: 'throttled' };

  await sendPushToUsers({
    userIds: [],
    title: '🚨 الشيفت بدون تغطية',
    body: `${SHIFT_LABELS_AR[shift]} — ${scheduled.length} مودريتور مجدول لكن محدش online دلوقتي`,
    event: 'moderator_coverage_gap',
    includeAdmins: true,
  });

  return { alerted: true };
}

/**
 * Detects scheduled moderators who haven't logged in by `LATE_LOGIN_GRACE_MIN`
 * minutes past their shift start. Fires `moderator_late` once per moderator
 * per shift per day.
 *
 * Intended to be triggered by webhook events (cheap to call repeatedly —
 * throttle prevents duplicate fires).
 */
export async function checkAndAlertLateLogins(): Promise<{ alerted: number }> {
  if (getApps().length === 0) return { alerted: 0 };
  const config = await getShiftConfig();
  const { day, shift } = getCurrentShiftSlot(config);
  if (!shift) return { alerted: 0 };

  // Only fire after the grace period has passed since shift start.
  const tz = config.timezone || 'Africa/Cairo';
  const nowParts = new Date().toLocaleString('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hour12: false });
  const [hStr, mStr] = nowParts.split(':');
  const hour = Number(hStr);
  const minute = Number(mStr);
  const shiftStart = config[shift].startHour;
  const minutesSinceShiftStart = (hour - shiftStart) * 60 + minute;
  if (minutesSinceShiftStart < LATE_LOGIN_GRACE_MIN || minutesSinceShiftStart > 240) {
    // Either still inside grace OR too late to alert (>4h into the shift).
    return { alerted: 0 };
  }

  const scheduled = await getOnShiftModerators(day, shift);
  if (scheduled.length === 0) return { alerted: 0 };

  const db = getFirestore();
  const usersSnap = await db.collection('users').where('role', '==', 'moderator').limit(500).get();
  const userMap = new Map<string, { name: string }>();
  usersSnap.forEach((d) => {
    if (!isActiveUser(d.data() as { isActive?: boolean })) return;
    userMap.set((d.data().uid as string) || d.id, { name: (d.data().name as string) || (d.data().email as string) || 'مشرف' });
  });

  let alerted = 0;
  for (const uid of scheduled) {
    const presSnap = await db.collection('moderator_presence').doc(uid).get();
    const last = (presSnap.data()?.lastHeartbeatAt as Timestamp | undefined)?.toMillis() ?? 0;
    const stillOffline = (Date.now() - last) > OFFLINE_THRESHOLD_MS;
    if (!stillOffline) continue;

    const key = `late_${todayKey()}_${shift}_${uid}`;
    const fire = await shouldFire(key, 8 * 60); // once per shift per day
    if (!fire) continue;

    const name = userMap.get(uid)?.name || 'مشرف';
    await sendPushToUsers({
      userIds: [],
      title: '⏰ مودريتور متأخر',
      body: `${name} مجدول لـ ${SHIFT_LABELS_AR[shift]} ولسه مش online (بعد ${LATE_LOGIN_GRACE_MIN} د من بداية الشيفت)`,
      event: 'moderator_late',
      includeAdmins: true,
    });
    alerted++;
  }

  return { alerted };
}
