import { classifyTiming, checkInTiming, checkoutDecision } from './checkin-timing';
// Server-only. Employee attendance check-in over the dedicated WAHA number.
//
// Flow:
//  - Employees text a DEDICATED WAHA number (ATTENDANCE_WAHA_SESSION). The WAHA
//    webhook routes those messages here (isolated from the customer pipeline).
//  - A known, tracked employee + a recognized Arabic keyword → we record the day's
//    status in `employee_attendance/{YYYY-MM-DD}_{uid}` and reply a free-form
//    confirmation (WAHA has no 24h window, so replies + reminders are always free).
//  - A 1–2-min sweep cron (runAttendanceSweep) nudges at grace-end, then marks 'absent'
//    at the cutoff (deadline + 2h) + manager/admin push alert.
//
// Deadline (Cairo) is PER-EMPLOYEE: moderators from their scheduled shift start (morning/
// evening/night via ShiftConfig), designers + shift-less staff a fixed 10:00. A check-in is
// on-time within GRACE, "late" (flagged) up to the cutoff, then CLOSED. Friday = off; a
// moderator not on shift that day = off. "مد ربع ساعة" extends the on-time grace +15m.
import { ATTENDANCE_RULES_V4_FROM } from './deductions';
import { verifyHomeLocation } from './location-ref';
import { after } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { SharedQueryCache } from '@/lib/server/shared-query-cache';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { safeNormalizePhone, samePhoneNumber } from '@/lib/phone';
import { businessYmd, businessWeekday, businessStartOfDayMsForYmd, BUSINESS_TZ } from '@/lib/tz';
import { normalizePhoneForConversationId, isLidJid } from '@/lib/gateway/normalize';
import { resolveLidToPhone, sendWahaText } from '@/lib/gateway/waha-client';
import { sendPushToUsers } from '@/lib/push-fcm';
import { classifyAttendanceIntent, type AttendanceIntent } from './keywords';
import { getAttendanceSettings } from './settings-service';
import { LOCATION_REASON_AR, verifyLocation, type AttendanceSettings, type LocationVerdict } from './settings-types';
import { resolvedSchedule } from '../shift-overrides';
import { loadShiftOverrides } from '../shift-override-store';
import { getShiftConfig } from '@/lib/shift-service';
import { resolveAttendanceSession } from './resolve-session';
import { checkoutUntilHourOf, type ShiftConfig, type ShiftHours, type WeekSchedule, type DayOfWeek } from '@/lib/shift-types';
import type { WahaWebhookEnvelope, WahaMessagePayload } from '@/lib/types/gateway';
import type { AttendancePolicy } from '@/lib/types/user';

export type EmployeeAttendanceStatus =
  | 'pending'          // reminder sent, not yet resolved (transient)
  | 'present_offline'
  | 'present_online'
  | 'leave_planned'
  | 'emergency'
  | 'late_extended'
  | 'absent';

export const ATTENDANCE_COLLECTION = 'employee_attendance';

// Config (env). The feature is only "on" when a WAHA session is configured.
const ATTENDANCE_SESSION = (process.env.ATTENDANCE_WAHA_SESSION || '').trim();
const ATTENDANCE_NUMBER = (process.env.ATTENDANCE_WHATSAPP_NUMBER || '').trim();

// Check-in deadline is PER-EMPLOYEE: moderators from their scheduled shift start
// (morning/evening/night via ShiftConfig), everyone else a fixed office hour.
// After the deadline: on-time within the grace window, then "late" up to the cutoff, then CLOSED.
//
// ⚠️ The grace / cutoff / extension windows now come from `attendance_settings` so the
// manager can retune them from the dashboard (owner decision, Aug 2026). They used to be
// the constants GRACE_MIN=15 / LATE_CUTOFF_MIN=120 / LATE_EXTENSION_MIN=15 — the defaults
// in DEFAULT_ATTENDANCE_SETTINGS keep behaviour identical until someone edits them, EXCEPT
// grace which drops 15→9 so the "on time" flag agrees with the deduction ladder (a 12-minute
// check-in cannot be shown green and still cost a quarter day).
const DESIGNER_DEADLINE_HOUR = 10;      // designers + shift-less staff
const MIN = 60_000;

const STAFF_ROLES = ['moderator', 'designer', 'team_leader', 'moderator_manager', 'designer_manager', 'admin'];
const MANAGER_ROLES = new Set(['team_leader', 'moderator_manager', 'designer_manager']);
const TERMINAL = new Set<EmployeeAttendanceStatus>([
  'present_offline', 'present_online', 'leave_planned', 'emergency', 'absent',
]);

type WorkMode = 'office' | 'remote';
interface StaffRef {
  uid: string;
  name: string;
  role: string;
  phoneNumber: string;
  e164: string;    // "+20..."
  digits: string;  // "20..." (WAHA chatId form)
  mode: WorkMode;
  policy: AttendancePolicy; // office_only | hybrid (default hybrid)
  shiftSchedule?: WeekSchedule; // moderators: per-day shifts → deadline; designers have none
  tracked: boolean;
  ambiguous: boolean; // same phone number on 2+ staff docs → can't attribute a check-in
  weeklyOffDays?: DayOfWeek[]; // per-employee weekly off; empty/absent ⇒ the company-wide setting
  requireLocation: boolean;    // office check-in must be GPS-verified
  startYmd?: string;           // the system only applies from this Cairo date onward
}

/** Minimal tracked-employee shape for the monthly penalty cron + reports. */
export interface TrackedEmployee {
  uid: string;
  name: string;
  role: string;
  policy: AttendancePolicy;
}

// ---- Whether an incoming WAHA envelope belongs to the attendance number --------
export function isAttendanceSession(env: { session?: string; me?: { id?: string | null } | null }): boolean {
  if (!ATTENDANCE_SESSION && !ATTENDANCE_NUMBER) return false; // feature not configured
  if (ATTENDANCE_SESSION && env.session === ATTENDANCE_SESSION) return true;
  if (ATTENDANCE_NUMBER && env.me?.id && samePhoneNumber(env.me.id, ATTENDANCE_NUMBER)) return true;
  return false;
}

/**
 * أسماء جلسات WAHA اللي بتخص رقم الحضور — **متحلّة بالرقم، مش باسم الجلسة**.
 *
 * ⚠️ ليه ده موجود (6 سبتمبر 2026): الدالة القديمة `isAttendanceSessionName` (اتشالت) كانت بتقارن باسم
 * الجلسة الجاي من `ATTENDANCE_WAHA_SESSION`. شيل رقم من الداشبورد وضيفه تاني =
 * اسم جلسة عشوائي جديد، والمتغيّر بيفضل على الاسم القديم. وده حصل فعلاً: المتغيّر
 * لسه `gw_cveeez_45f977a6` والجلسة الحيّة لرقم 501 بقت `gw_cveeez_169079f5`،
 * فالمقارنة بقت بترجّع `false` دايمًا و**الاستثناء اتكسر بصمت**: كرون الباك فيل
 * بقى ممكن يسحب خيوط تسجيل حضور الموظفين ويعرضها كمحادثات عملاء.
 *
 * الحل: الرقم (`ATTENDANCE_WHATSAPP_NUMBER`) هو المرجع الثابت اللي مبيتغيّرش لما
 * الجلسة تتعمل من أول. بنلف على `gateway_sessions` وناخد أي جلسة `jid`/`phone`
 * بتاعها بيطابق الرقم ده — بالإضافة لاسم المتغيّر (لو لسه صح).
 *
 * مكاش (5 دقايق): الدالة دي بتتنده من كرون بيشتغل كل شوية، ومحتاجاش قراءة كل مرة.
 */
let _attendanceSessionsCache: { at: number; names: Set<string> } | null = null;
const ATTENDANCE_SESSIONS_TTL_MS = 5 * 60 * 1000;

export async function resolveAttendanceSessionNames(): Promise<Set<string>> {
  if (_attendanceSessionsCache && Date.now() - _attendanceSessionsCache.at < ATTENDANCE_SESSIONS_TTL_MS) {
    return _attendanceSessionsCache.names;
  }
  const names = new Set<string>();
  if (ATTENDANCE_SESSION) names.add(ATTENDANCE_SESSION);

  if (ATTENDANCE_NUMBER) {
    try {
      const snap = await getAdminDb().collection('gateway_sessions').get();
      for (const doc of snap.docs) {
        const d = doc.data() as { jid?: string | null; phone?: string | null };
        for (const raw of [d.jid, d.phone]) {
          if (raw && samePhoneNumber(String(raw), ATTENDANCE_NUMBER)) names.add(doc.id);
        }
      }
    } catch (e) {
      // فشل القراءة → بنرجّع اللي عندنا من الـenv من غير كاش، عشان المحاولة
      // الجاية تعيد الحل بدل ما تثبّت نتيجة ناقصة لخمس دقايق.
      console.error('[attendance] resolve session names failed', e);
      return names;
    }
  }

  _attendanceSessionsCache = { at: Date.now(), names };
  return names;
}

// ---- Cached staff lookup (avoid a Firestore read on every inbound webhook) ------
let _staffCache: { at: number; list: StaffRef[]; byPhone: Map<string, StaffRef> } | null = null;
const STAFF_TTL_MS = 5 * MIN;

// One live `users` listener per process, shared across route bundles (globalThis): the 2-min sweep's
// `force` read re-fetched every staff doc per run (~32K reads/day on the Oct-22 meter). The listener
// pays the snapshot once, then one read per changed user — and stays as fresh as the forced read was.
const STAFF_LIVE_KEY = Symbol.for('cveeez.attendance.staffLive');
function staffLive(): SharedQueryCache<Record<string, unknown>> {
  const g = globalThis as unknown as Record<symbol, SharedQueryCache<Record<string, unknown>> | undefined>;
  return g[STAFF_LIVE_KEY] ??= new SharedQueryCache<Record<string, unknown>>({
    idleMs: 12 * 60 * MIN,
    subscribe: (receive, fail) => getAdminDb().collection('users').where('role', 'in', STAFF_ROLES).onSnapshot(snap => {
      receive(snap.docChanges().map(change => ({ id: change.doc.id, type: change.type,
        value: change.type === 'removed' ? undefined : change.doc.data() })));
    }, fail),
  });
}

async function staffDocs(): Promise<Array<[string, Record<string, unknown>]>> {
  try {
    return [...(await staffLive().read()).entries()];
  } catch (e) {
    console.warn('[attendance] staff listener unavailable, direct read', e);
    const snap = await getAdminDb().collection('users').where('role', 'in', STAFF_ROLES).get();
    return snap.docs.map(d => [d.id, d.data() as Record<string, unknown>]);
  }
}

async function loadStaff(force = false): Promise<{ list: StaffRef[]; byPhone: Map<string, StaffRef> }> {
  if (!force && _staffCache && Date.now() - _staffCache.at < STAFF_TTL_MS) return _staffCache;
  const docs = await staffDocs();
  const raw: StaffRef[] = [];
  const phoneCount = new Map<string, number>();
  docs.forEach(([id, u]) => {
    if (u.isActive === false) return;
    const e164 = safeNormalizePhone(u.phoneNumber as string | undefined);

    const ap = u.attendanceProfile as {
      mode?: string; track?: boolean; policy?: string;
      requireLocation?: boolean; weeklyOffDays?: DayOfWeek[]; startYmd?: string;
    } | undefined;
    const mode: WorkMode = ap?.mode === 'remote' ? 'remote' : 'office';
    const policy: AttendancePolicy = ap?.policy === 'office_only' ? 'office_only' : 'hybrid';
    const role = String(u.role);
    const autoTrack = role === 'moderator' || role === 'designer';
    const tracked = ap?.track === false ? false : ap?.track === true ? true : autoTrack;
    raw.push({
      weeklyOffDays: Array.isArray(ap?.weeklyOffDays) && ap.weeklyOffDays.length > 0 ? ap.weeklyOffDays : undefined,
      requireLocation: ap?.requireLocation === true,
      startYmd: typeof ap?.startYmd === 'string' && ap.startYmd ? ap.startYmd : undefined,
      uid: id,
      name: (u.name as string) || 'زميلنا',
      role,
      phoneNumber: (u.phoneNumber as string) || '',
      e164: e164 || '',
      digits: (e164 || '').replace(/\D/g, ''),
      mode,
      policy,
      shiftSchedule: u.shiftSchedule as WeekSchedule | undefined,
      tracked,
      ambiguous: false,
    });
    if (e164) phoneCount.set(e164, (phoneCount.get(e164) || 0) + 1);
  });
  // Flag duplicate phones so one staff doc can't silently shadow another (a shadowed
  // employee would otherwise be marked absent daily even while actively texting).
  const list: StaffRef[] = [];
  const byPhone = new Map<string, StaffRef>();
  for (const ref of raw) {
    ref.ambiguous = (phoneCount.get(ref.e164) || 0) > 1;
    list.push(ref);
    if (ref.e164) byPhone.set(ref.e164, ref); // on collision the last wins, but BOTH are flagged ambiguous
  }
  _staffCache = { at: Date.now(), list, byPhone };
  return _staffCache;
}

// ---- Per-employee deadline + late/closed timing --------------------------------
function weekdayForYmd(ymd: string): DayOfWeek {
  const [y, m, d] = ymd.split('-').map(Number);
  return businessWeekday(Date.UTC(y, m - 1, d, 12)); // noon UTC → correct Cairo weekday (DST-safe)
}

/** The scheduled shift bounds for an employee on a weekday; null = OFF. */
function shiftHoursFor(
  role: string,
  shiftSchedule: WeekSchedule | undefined,
  weekday: DayOfWeek,
  ymd: string,
  config: ShiftConfig,
  settings: AttendanceSettings,
  weeklyOffDays?: DayOfWeek[],
): { startHour: number; endHour: number; checkoutUntilHour: number } | null {
  // Weekly off-day + official holidays are configurable now (per employee, falling back to
  // the company-wide list). Friday used to be hard-coded in three places.
  const offDays = weeklyOffDays && weeklyOffDays.length > 0 ? weeklyOffDays : settings.weeklyOffDays;
  if (offDays.includes(weekday)) return null;
  if (settings.holidays.includes(ymd)) return null;

  if (shiftSchedule) {
    const day = shiftSchedule[weekday];
    if (!day) return null; // scheduled worker, off today
    const spans: ShiftHours[] = [];
    if (day.morning) spans.push(config.morning);
    if (day.evening) spans.push(config.evening);
    if (day.night && config.night) spans.push(config.night);
    if (spans.length === 0) return null;
    // Earliest start, latest end — a moderator on two shifts is expected from the first
    // start to the last end, which is what check-out needs to judge an early leave.
    return {
      startHour: Math.min(...spans.map((s) => s.startHour)),
      endHour: Math.max(...spans.map((s) => s.endHour)),
      checkoutUntilHour: Math.max(...spans.map(checkoutUntilHourOf)),
    };
  }
  // No schedule set: a moderator's shift is unknown → treat as OFF (don't guess 10:00 and wrongly
  // absent an evening/night moderator whose grid was never saved). Designers/others → fixed hour.
  if (role === 'moderator') return null;
  return { startHour: DESIGNER_DEADLINE_HOUR, endHour: config.morning.endHour, checkoutUntilHour: checkoutUntilHourOf(config.morning) };
}

/** { off, deadlineMs, endMs } for an employee on a Cairo day. off ⇒ not expected (no absence). */
function employeeDeadline(
  role: string, shiftSchedule: WeekSchedule | undefined, ymd: string,
  config: ShiftConfig, settings: AttendanceSettings, weeklyOffDays?: DayOfWeek[],
): { off: boolean; deadlineMs: number; endMs: number; checkoutUntilMs: number } {
  const span = shiftHoursFor(role, shiftSchedule, weekdayForYmd(ymd), ymd, config, settings, weeklyOffDays);
  if (!span) return { off: true, deadlineMs: 0, endMs: 0, checkoutUntilMs: 0 };
  const dayStart = businessStartOfDayMsForYmd(ymd);
  // endHour 24 (evening shift) lands on the next Cairo midnight — that is the intended
  // instant, and businessStartOfDayMsForYmd + 24h is DST-correct here because Egypt's
  // transitions happen at midnight, never mid-shift.
  return {
    off: false,
    deadlineMs: dayStart + span.startHour * 3_600_000,
    endMs: dayStart + span.endHour * 3_600_000,
    checkoutUntilMs: dayStart + span.checkoutUntilHour * 3_600_000,
  };
}

/**
 * هل الموظف ده متوقّع منه شغل في اليوم ده؟ (يوم إجازة أسبوعية، أجازة رسمية، أو مش
 * على شيفت ⇒ لأ). مُصدَّرة عشان محرّك الخصومات الشهري يسأل نفس السؤال بنفس المنطق —
 * أي نسخة تانية من القاعدة دي معناها إن الغياب هيتحسب في مكان ومش هيتحسب في التاني.
 */
export function isExpectedOnDay(
  role: string, shiftSchedule: WeekSchedule | undefined, ymd: string,
  config: ShiftConfig, settings: AttendanceSettings, weeklyOffDays?: DayOfWeek[],
): { expected: boolean; startHour: number | null; endHour: number | null } {
  const span = shiftHoursFor(role, shiftSchedule, weekdayForYmd(ymd), ymd, config, settings, weeklyOffDays);
  return span
    ? { expected: true, startHour: span.startHour, endHour: span.endHour }
    : { expected: false, startHour: null, endHour: null };
}

// Reused: the 2-minute sweep calls this for every employee (a formatter per call leaks ICU memory, see tz.ts).
const minuteFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TZ, hour: '2-digit', minute: '2-digit', hour12: false });
function cairoMinuteOfDay(nowMs: number): number {
  const [h, m] = minuteFormatter.format(nowMs).split(':').map(Number);
  return h * 60 + m;
}

/** The sweep only needs Firestore work near a shift/designer deadline (through the cutoff). */
function sweepActive(nowMs: number, config: ShiftConfig, settings: AttendanceSettings): boolean {
  const now = cairoMinuteOfDay(nowMs);
  const starts = [config.morning.startHour, config.evening.startHour, DESIGNER_DEADLINE_HOUR];
  if (config.night) starts.push(config.night.startHour);
  const windowMin = settings.graceMinutes + settings.lateCutoffMinutes + 30; // deadline .. cutoff + buffer
  return starts.some((h) => now >= h * 60 && now <= h * 60 + windowMin);
}

const CLOSED_REPLY = 'الحضور اتقفل النهاردة (اتأخرت أكتر من ساعتين عن ميعادك). كلّم الإدارة عشان يتسجّل يدوي.';

function statusLabel(status: EmployeeAttendanceStatus): string {
  switch (status) {
    case 'present_offline': return 'حاضر أوفلاين';
    case 'present_online': return 'حاضر أونلاين';
    case 'leave_planned': return 'إجازة متفق عليها';
    case 'emergency': return 'طوارئ';
    case 'late_extended': return 'هيتأخر ربع ساعة';
    case 'absent': return 'غياب';
    default: return 'بانتظار التسجيل';
  }
}

function roleLabel(role: string): string {
  switch (role) {
    case 'moderator': return 'مودريتور';
    case 'designer': return 'مصمم';
    case 'team_leader': return 'قائد فريق';
    case 'moderator_manager': return 'مدير مودريتور';
    case 'designer_manager': return 'مدير مصممين';
    case 'admin': return 'أدمن';
    default: return role;
  }
}

function confirmText(status: EmployeeAttendanceStatus): string {
  switch (status) {
    case 'present_offline': return '✅ تم تسجيل حضورك أوفلاين (بالمكتب) النهاردة، بالتوفيق 💪';
    case 'present_online': return '✅ تم تسجيل حضورك أونلاين (ريموت) النهاردة، بالتوفيق 💪';
    case 'leave_planned': return '✅ تم تسجيل إجازتك المتفق عليها مسبقًا. يوم سعيد 🌿';
    case 'emergency': return '🆘 سلامتك — تم تسجيل ظرف طارئ النهاردة وهنبلّغ الإدارة.';
    case 'late_extended': return '⏱️ تمام، اتسجّل إنك هتأخر ربع ساعة. مستنينك 👍';
    case 'absent': return 'تم تسجيل الغياب النهاردة. لو فيه ظرف كلّم إدارتك.';
    default: return '✅ تم التسجيل.';
  }
}

function buildHelpMessage(name: string): string {
  return (
    `أهلاً يا ${name} 👋\n` +
    `لتسجيل حضورك ابعت واحدة من دول (أو رقم من 1 لـ5):\n` +
    `1️⃣ تم الحضور أوف لاين (بالمكتب)\n` +
    `2️⃣ تم الحضور أون لاين (ريموت)\n` +
    `3️⃣ إجازة تم الاتفاق عليها مسبقًا\n` +
    `4️⃣ طوارئ\n` +
    `5️⃣ مد ربع ساعة`
  );
}

function buildReminderMessage(name: string): string {
  return (
    `⏰ يا ${name}، متنسيش تسجّل حضورك — ميعادك قرّب.\n` +
    `ابعت رقم أو اكتب:\n` +
    `1️⃣ حاضر أوفلاين (بالمكتب)\n` +
    `2️⃣ حاضر أونلاين (ريموت)\n` +
    `3️⃣ إجازة متفق عليها\n` +
    `4️⃣ طوارئ\n` +
    `5️⃣ مد ربع ساعة`
  );
}

async function sendAttendanceText(session: string, digits: string, text: string): Promise<void> {
  try {
    await sendWahaText(session, digits, text);
  } catch (e) {
    console.error('[attendance] WAHA send failed', digits, e);
  }
}

// ---- Manager/admin notification (push only; reuses the existing FCM path) --------
async function notifyManagers(title: string, body: string, excludeUid?: string): Promise<void> {
  try {
    const { list } = await loadStaff();
    const managerUids = list
      .filter((s) => MANAGER_ROLES.has(s.role))
      .map((s) => s.uid)
      .filter((u) => u && u !== excludeUid);
    await sendPushToUsers({
      userIds: managerUids,
      includeAdmins: true,
      title,
      body,
      event: 'employee_absent',
      link: '/dashboard/attendance',
    });
  } catch (e) {
    console.error('[attendance] notifyManagers failed', e);
  }
}

// ---- Record a check-in ----------------------------------------------------------
interface CheckinOutcome {
  reason: string;
  replyText?: string;
  notifyManagers?: { title: string; body: string };
}

async function recordCheckin(
  emp: StaffRef,
  intent: AttendanceIntent,
  ctx: { ymd: string; providerMessageId: string; rawText: string; nowMs: number },
): Promise<CheckinOutcome> {
  if (ctx.ymd < businessYmd(Date.now())) return { reason: 'past-day' };
  const db = getAdminDb();
  const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ctx.ymd}_${emp.uid}`);
  const snap = await ref.get();
  const existing = snap.exists ? (snap.data() as Record<string, unknown>) : null;

  // Redelivery of the same WAHA message → no-op (Meta/WAHA resend until 200).
  if (existing && existing.lastProviderMessageId === ctx.providerMessageId) {
    return { reason: 'duplicate' };
  }

  if (intent === 'leave_planned' || intent === 'emergency') {
    const leaveRef = db.collection('leave_requests').doc(ctx.ymd + '_' + emp.uid + '_wa');
    await db.runTransaction(async tx => {
      const previous = await tx.get(leaveRef);
      if (previous.exists && previous.data()?.status !== 'pending') return;
      tx.set(leaveRef, {
        userId: emp.uid,
        requestedBy: emp.uid,
        userName: emp.name,
        role: emp.role,
        kind: 'leave',
        dayCount: 1,
        fromYmd: ctx.ymd,
        toYmd: ctx.ymd,
        reason: ctx.rawText || 'طلب إجازة',
        requestedAt: ctx.nowMs,
        createdAt: Timestamp.now(),
        status: 'pending',
        updatedAt: Timestamp.now(),
      }, { merge: true });
    });
    return { reason: 'leave-requested', replyText: 'تم إرسال طلب الإجازة للإدارة؛ الحضور لا يتغير إلا بعد الموافقة.' };
  }
  const now = Timestamp.now();
  const config = await getShiftConfig();
  const settings = await getAttendanceSettings();
  const dl = employeeDeadline(emp.role, resolvedSchedule(emp.shiftSchedule, emp.uid, ctx.ymd, await loadShiftOverrides(ctx.ymd)), ctx.ymd, config, settings, emp.weeklyOffDays);

  // Resolve a bare "حاضر" to the employee's expected mode.
  const status: EmployeeAttendanceStatus =
    intent === 'present_generic'
      ? emp.mode === 'remote' ? 'present_online' : 'present_offline'
      : (intent as EmployeeAttendanceStatus);

  const historyEntry = {
    at: now,
    intent,
    status,
    text: (ctx.rawText || '').slice(0, 200),
    msgId: ctx.providerMessageId,
  };

  const base: Record<string, unknown> = {
    uid: emp.uid,
    name: emp.name,
    role: emp.role,
    ymd: ctx.ymd,
    expectedMode: emp.mode,
    phone: emp.phoneNumber,
    lastProviderMessageId: ctx.providerMessageId,
    source: 'wa_text',
    updatedAt: now,
    history: FieldValue.arrayUnion(historyEntry),
  };

  // A minimal "touch" write: records the interaction + dedup id + history WITHOUT changing an
  // already-resolved status/source. Stamps identity so the doc is always queryable (has uid/ymd).
  const touch = { uid: emp.uid, name: emp.name, role: emp.role, ymd: ctx.ymd, lastProviderMessageId: ctx.providerMessageId, updatedAt: now, history: FieldValue.arrayUnion(historyEntry) };

  // A manager's deliberate 'absent' isn't reversible by the employee's own check-in.
  if (existing?.status === 'absent' && existing?.source === 'manager_override') {
    await ref.set(touch, { merge: true });
    return { reason: 'manager-absent', replyText: 'الإدارة سجّلتك غياب النهاردة. لو فيه ظرف كلّمهم.' };
  }

  // "مد ربع ساعة" — only meaningful before the day is resolved.
  if (intent === 'late_extended') {
    const existingStatus = existing?.status as EmployeeAttendanceStatus | undefined;
    if (existingStatus && ['present_offline', 'present_online', 'leave_planned', 'emergency'].includes(existingStatus)) {
      await ref.set(touch, { merge: true });
      return { reason: 'late-after-present', replyText: '👍 إنت مسجّل حضور بالفعل النهاردة.' };
    }
    if (existingStatus === 'absent') {
      // Already auto-absent — an extension can't retroactively grant grace (that would
      // silently reverse the absence + re-trigger a second manager alert). Guide them instead.
      await ref.set(touch, { merge: true });
      return {
        reason: 'late-after-absent',
        replyText: 'إنت متسجّل غياب النهاردة. لو حضرت ابعت «حاضر أوفلاين» أو «حاضر أونلاين»، أو كلّم الإدارة.',
      };
    }
    const prevUntil = typeof existing?.lateExtendedUntilMs === 'number' ? (existing.lateExtendedUntilMs as number) : 0;
    // Anchor to the LATER of (deadline, previous extension, now) so a request sent AFTER the
    // deadline still yields a real +15 min grace instead of an already-past extension. But CAP it
    // at the absolute cutoff so stacked extensions can never let someone evade the absent mark.
    let until = Math.max(dl.off ? ctx.nowMs : dl.deadlineMs, prevUntil, ctx.nowMs) + settings.lateExtensionMinutes * MIN;
    if (!dl.off) until = Math.min(until, dl.deadlineMs + settings.lateCutoffMinutes * MIN);
    await ref.set(
      {
        ...base,
        status: 'late_extended',
        lateExtendedUntilMs: until,
        // Restart the reminder cycle against the new deadline.
        reminderSentAt: null,
        reminderSentAtMs: null,
        markedAbsentAt: null,
        markedAbsentAtMs: null,
      },
      { merge: true },
    );
    return { reason: 'late_extended', replyText: confirmText('late_extended') };
  }

  // Timing (present only): on-time / late / CLOSED (past cutoff → reject, stays absent).
  let late = false;
  let lateMinutes = 0;
  if ((status === 'present_offline' || status === 'present_online') && !dl.off) {
    const lu = typeof existing?.lateExtendedUntilMs === 'number' ? (existing.lateExtendedUntilMs as number) : 0;
    const timing = classifyTiming(dl.deadlineMs, ctx.nowMs, lu, settings);
    if (timing === 'closed') {
      await ref.set(touch, { merge: true }); // record the attempt only; don't set present
      return { reason: 'closed', replyText: CLOSED_REPLY };
    }
    if (timing === 'late') {
      late = true;
      lateMinutes = Math.max(1, Math.round((ctx.nowMs - dl.deadlineMs) / MIN));
    }
  }

  // Terminal present / leave / emergency.
  const wasAbsent = existing?.status === 'absent';
  const write: Record<string, unknown> = {
    ...base,
    status,
    checkInAt: (existing?.checkInAt as Timestamp | undefined) ?? now,
    markedAbsentAt: null,
    markedAbsentAtMs: null,
    late,
    lateMinutes: late ? lateMinutes : null,
  };
  if (wasAbsent) write.lateCorrection = true;
  // نفس حقول الانصراف اللي تسجيل الداشبورد بيكتبها — من غيرها اليوم ده ما كانش
  // بيتقفل تلقائي ولا الانصراف بيعرف نهاية الشيفت.
  if ((status === 'present_offline' || status === 'present_online') && !dl.off) {
    write.shiftEndMs = dl.endMs;
    write.checkoutUntilMs = dl.checkoutUntilMs;
  }
  await ref.set(write, { merge: true });

  const outcome: CheckinOutcome = {
    reason: wasAbsent ? 'late-correction' : late ? 'checked-in-late' : 'checked-in',
    replyText: confirmText(status) + (late ? `\n⚠️ متأخر ${lateMinutes} دقيقة عن ميعادك.` : ''),
  };
  if (wasAbsent) {
    outcome.notifyManagers = {
      title: '↩️ حضور متأخر',
      body: `${emp.name} (${roleLabel(emp.role)}) كان متسجّل غياب النهاردة وسجّل حضوره دلوقتي (${statusLabel(status)}).`,
    };
  }
  return outcome;
}

/**
 * Record a check-in with an EXPLICIT terminal status (dashboard button + any non-keyword
 * caller). Mirrors recordCheckin's terminal write so the manager page / sweep / monthly
 * aggregation read a consistent doc; notifies managers if this reverses an auto-absent.
 * Idempotent per day (same doc id, last-write-wins).
 */
export async function recordCheckinForUser(params: {
  uid: string;
  name: string;
  role: string;
  status: 'present_offline' | 'present_online' | 'leave_planned' | 'emergency';
  expectedMode: WorkMode;
  source: string;
  phone?: string | null;
  nowMs?: number;
  shiftSchedule?: WeekSchedule;
  weeklyOffDays?: DayOfWeek[];
  /** Raw GPS fix from the browser. NEVER trust a client-computed "I'm at the office". */
  location?: { lat: number; lng: number; accuracy?: number | null } | null;
  /** This employee's office check-in is supposed to be GPS-verified. */
  requireLocation?: boolean;
  /** الأماكن المسموح لهذا الموظف التسجيل منها (بالـid). فاضية = أي مكان مسجّل. */
  allowedLocationIds?: string[] | null;
  homeLocation?: { lat: number; lng: number } | null;
}): Promise<{
  status: EmployeeAttendanceStatus; wasLateCorrection: boolean; rejected?: boolean;
  late?: boolean; lateMinutes?: number; location?: LocationVerdict;
  /** حاضر «من المكتب» وهو مش في المكتب — الحضور ما اتسجّلش. */
  notAtOffice?: LocationVerdict;
}> {
  if (params.status === 'leave_planned' || params.status === 'emergency') {
    return { status: params.status, wasLateCorrection: false, rejected: true };
  }
  const db = getAdminDb();
  const nowMs = params.nowMs ?? Date.now();
  const ymd = businessYmd(nowMs);
  if (ymd < businessYmd(Date.now())) return { status: params.status, wasLateCorrection: false, rejected: true };
  const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${params.uid}`);
  const snap = await ref.get();
  const existing = snap.exists ? (snap.data() as Record<string, unknown>) : null;
  const now = Timestamp.now();

  // A manager's deliberate 'absent' isn't reversible by the employee's own check-in.
  if (existing?.status === 'absent' && existing?.source === 'manager_override') {
    await ref.set(
      { uid: params.uid, name: params.name, role: params.role, ymd, updatedAt: now, history: FieldValue.arrayUnion({ at: now, intent: params.source, status: 'blocked_manager_absent', text: '' }) },
      { merge: true },
    );
    return { status: params.status, wasLateCorrection: false, rejected: true };
  }

  const settings = await getAttendanceSettings();

  // Location verdict is computed HERE, on the server, from the raw fix. The browser only
  // reports coordinates — if it decided "verified" itself, one crafted request would forge
  // an office day. (A spoofed GPS extension can still lie about the coordinates; that limit
  // is inherent to browser geolocation and was accepted by the owner.)
  let locationVerdict: LocationVerdict | undefined;
  const isPresent = params.status === 'present_offline' || params.status === 'present_online';
  if (isPresent && params.status === 'present_online') {
    const configured = settings.locations.filter(l => params.allowedLocationIds?.includes(l.id));
    const locations = params.homeLocation
      ? [{ id: 'home', label: 'البيت', ...params.homeLocation, radiusMeters: 300 }]
      : configured.map(l => ({ ...l, radiusMeters: 300 }));
    locationVerdict = verifyHomeLocation(params.location, locations);
  }
  // «حاضر من المكتب» لازم يكون فعلاً جوّه نطاق المكتب (قرار المالك، أكتوبر 2026 — كان من
  // غير تحقق). مكتب مش متسجّل في الإعدادات = إعداد ناقص، فبنسجّل «غير مؤكد» مش بنرفض.
  if (params.status === 'present_offline') {
    locationVerdict = verifyLocation(params.location, settings, params.allowedLocationIds);
    if (!locationVerdict.verified && locationVerdict.reason !== 'no-locations-configured') {
      await ref.set({
        uid: params.uid, name: params.name, role: params.role, ymd, updatedAt: now,
        history: FieldValue.arrayUnion({
          at: now, intent: params.source, status: 'rejected_not_at_office',
          text: `${locationVerdict.reason}${locationVerdict.distanceMeters != null ? ` · ${locationVerdict.distanceMeters}م` : ''}`,
        }),
      }, { merge: true });
      return { status: params.status, wasLateCorrection: false, notAtOffice: locationVerdict };
    }
  }

  // Timing (present only): CLOSED past the cutoff → reject (don't set present).
  let late = false;
  let lateMinutes = 0;
  let shiftEndMs = 0;
  let checkoutUntilMs = 0;
  if (isPresent) {
    const config = await getShiftConfig();
    const dl = employeeDeadline(params.role, resolvedSchedule(params.shiftSchedule, params.uid, ymd, await loadShiftOverrides(ymd)), ymd, config, settings, params.weeklyOffDays);
    shiftEndMs = dl.endMs;
    checkoutUntilMs = dl.checkoutUntilMs;
    if (!dl.off) {
      const timing = checkInTiming(existing, dl.deadlineMs, nowMs, settings);
      if (timing.rejected) {
        await ref.set(
          { uid: params.uid, name: params.name, role: params.role, ymd, updatedAt: now, history: FieldValue.arrayUnion({ at: now, intent: params.source, status: 'rejected_closed', text: '' }) },
          { merge: true },
        );
        return { status: params.status, wasLateCorrection: false, rejected: true };
      }
      late = timing.late;
      lateMinutes = timing.lateMinutes;
    }
  }

  const wasAbsent = existing?.status === 'absent';
  const write: Record<string, unknown> = {
    uid: params.uid,
    name: params.name,
    role: params.role,
    ymd,
    expectedMode: params.expectedMode,
    phone: params.phone ?? existing?.phone ?? null,
    status: params.status,
    source: params.source,
    checkInAt: (existing?.checkInAt as Timestamp | undefined) ?? now,
    updatedAt: now,
    markedAbsentAt: null,
    markedAbsentAtMs: null,
    late,
    lateMinutes: late ? lateMinutes : null,
    history: FieldValue.arrayUnion({ at: now, intent: params.source, status: params.status, text: '' }),
  };
  if (shiftEndMs > 0) write.shiftEndMs = shiftEndMs; // انصراف: نهاية الشيفت المتوقّعة
  if (checkoutUntilMs > 0) write.checkoutUntilMs = checkoutUntilMs; // آخر ميعاد لزرار الانصراف
  if (locationVerdict) {
    write.locationVerdict = locationVerdict.verified ? 'verified' : 'unverified';
    // Unverified GPS is review evidence, never an owner-decided violation.
    write.locationVerified = locationVerdict.verified ? true : null;
    write.locationReason = locationVerdict.reason;
    write.locationDistanceMeters = locationVerdict.distanceMeters ?? null;
    write.locationLabel = locationVerdict.locationLabel ?? null;
    // الإحداثيات الخام بتتحفظ عشان المدير يقدر يراجع نزاع — مش عشان الحسبة.
    write.locationFix = params.location
      ? { lat: params.location.lat, lng: params.location.lng, accuracy: params.location.accuracy ?? null }
      : null;
  }
  if (wasAbsent) write.lateCorrection = true;
  await ref.set(write, { merge: true });

  // حضور «من المكتب» من غير تأكيد موقع لموظف مطلوب منه التأكيد: بيتسجّل عادي (قرار
  // المالك — مننعش الشغل)، بس المدير لازم يعرف عشان يحكم بنفسه.
  if (params.requireLocation && locationVerdict && !locationVerdict.verified) {
    await notifyManagers(
      '📍 حضور بموقع غير مؤكد',
      `${params.name} (${roleLabel(params.role)}) سجّل حضور والموقع مش متأكد — ${LOCATION_REASON_AR[locationVerdict.reason]}.`,
      params.uid,
    );
  }

  if (wasAbsent) {
    await notifyManagers(
      '↩️ حضور متأخر',
      `${params.name} (${roleLabel(params.role)}) كان متسجّل غياب النهاردة وسجّل حضوره دلوقتي (${statusLabel(params.status)}).`,
      params.uid,
    );
  }
  return { status: params.status, wasLateCorrection: wasAbsent, late, lateMinutes: late ? lateMinutes : 0, location: locationVerdict };
}

/**
 * تسجيل الانصراف. بيكتب على نفس مستند اليوم، وبيحسب دقايق الانصراف البدري مقارنة
 * بنهاية شيفت الموظف.
 *
 * انصراف من غير حضور مرفوض — لأنه كان هيخلّي اليوم «موجود بصفر دقيقة»، وده أسوأ من
 * ما يتسجّلش أصلاً: الغياب بيختفي والخصم بيبقى صفر.
 */
export async function recordCheckoutForUser(params: {
  uid: string;
  name: string;
  role: string;
  source: string;
  nowMs?: number;
  shiftSchedule?: WeekSchedule;
  weeklyOffDays?: DayOfWeek[];
  location?: { lat: number; lng: number; accuracy?: number | null } | null;
  /** الأماكن المسموح للموظف ده (بالـid) — نفس قايمة الحضور. فاضية = أي مكتب متسجّل. */
  allowedLocationIds?: string[] | null;
}): Promise<
  | { ok: true; earlyLeaveMinutes: number; workedMinutes: number }
  | { ok: false; error: 'not-checked-in' | 'already-checked-out' }
  | { ok: false; error: 'checkout-closed'; checkoutUntilMs: number }
  | { ok: false; error: 'not-at-office'; location: LocationVerdict }
> {
  const db = getAdminDb();
  const nowMs = params.nowMs ?? Date.now();
  const ymd = businessYmd(nowMs);
  const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${params.uid}`);
  const snap = await ref.get();
  const existing = snap.exists ? (snap.data() as Record<string, unknown>) : null;
  const status = existing?.status as EmployeeAttendanceStatus | undefined;

  if (!existing || !status || !['present_offline', 'present_online'].includes(status)) {
    return { ok: false, error: 'not-checked-in' };
  }
  if (existing.checkOutAtMs) return { ok: false, error: 'already-checked-out' };

  const config = await getShiftConfig();
  const settings = await getAttendanceSettings();
  const dl = employeeDeadline(params.role, resolvedSchedule(params.shiftSchedule, params.uid, ymd, await loadShiftOverrides(ymd)), ymd, config, settings, params.weeklyOffDays);
  // نهاية الشيفت المخزّنة وقت الحضور هي المرجع؛ لو مش موجودة (تسجيل قديم) نحسبها دلوقتي.
  const endMs = typeof existing.shiftEndMs === 'number' ? (existing.shiftEndMs as number) : dl.endMs;
  const checkoutUntilMs = typeof existing.checkoutUntilMs === 'number'
    ? (existing.checkoutUntilMs as number)
    : Math.max(endMs, dl.checkoutUntilMs);
  // حاضر من المكتب = لازم يكون في المكتب وهو بيمشي. الحكم في السيرفر من الإحداثيات الخام.
  const officeVerdict = status === 'present_offline'
    ? verifyLocation(params.location, settings, params.allowedLocationIds)
    : null;

  const decision = checkoutDecision({ status, nowMs, endMs, checkoutUntilMs, officeVerdict });
  const now = Timestamp.now();
  if (!decision.ok) {
    // المحاولة المرفوضة بتتسجّل (من غير ما تقفل اليوم) عشان المدير يشوفها لو حصل خلاف.
    await ref.set({
      updatedAt: now,
      history: FieldValue.arrayUnion({
        at: now, intent: params.source, status: `checkout_rejected_${decision.error}`,
        text: officeVerdict ? `${officeVerdict.reason}${officeVerdict.distanceMeters != null ? ` · ${officeVerdict.distanceMeters}م` : ''}` : '',
      }),
    }, { merge: true });
    return decision.error === 'checkout-closed'
      ? { ok: false, error: 'checkout-closed', checkoutUntilMs }
      : { ok: false, error: 'not-at-office', location: officeVerdict! };
  }

  const checkInMs = (existing.checkInAt as Timestamp | undefined)?.toMillis() ?? nowMs;
  const workedMinutes = Math.max(0, Math.round((nowMs - checkInMs) / MIN));

  await ref.set(
    {
      checkOutAt: now,
      checkOutAtMs: nowMs,
      checkOutSource: params.source,
      earlyLeaveMinutes: decision.earlyLeaveMinutes,
      workedMinutes,
      checkOutLocationFix: params.location
        ? { lat: params.location.lat, lng: params.location.lng, accuracy: params.location.accuracy ?? null }
        : null,
      ...(officeVerdict ? {
        checkOutLocationVerdict: officeVerdict.verified ? 'verified' : 'unverified',
        checkOutLocationReason: officeVerdict.reason,
        checkOutLocationDistanceMeters: officeVerdict.distanceMeters ?? null,
      } : {}),
      updatedAt: now,
      history: FieldValue.arrayUnion({ at: now, intent: params.source, status: 'checked_out', text: '' }),
    },
    { merge: true },
  );

  return { ok: true, earlyLeaveMinutes: decision.earlyLeaveMinutes, workedMinutes };
}

// ---- Inbound webhook entry point (from the WAHA route) --------------------------
export async function handleAttendanceInbound(
  env: WahaWebhookEnvelope<WahaMessagePayload>,
  payload: WahaMessagePayload,
): Promise<{ handled: boolean; reason?: string }> {
  const session = env.session;
  const rawFrom = payload.from || '';

  // Resolve the sender to a digits-only phone (may hit the WAHA lids API → can throw
  // transiently, which propagates so the webhook 500s and WAHA retries).
  const digits = isLidJid(rawFrom)
    ? await resolveLidToPhone(session, rawFrom)
    : normalizePhoneForConversationId(rawFrom);
  if (!digits) return { handled: false, reason: 'unresolved-sender' };

  const e164 = safeNormalizePhone(digits);
  if (!e164) return { handled: false, reason: 'bad-phone' };

  const { byPhone } = await loadStaff();
  const emp = byPhone.get(e164);
  if (!emp) return { handled: false, reason: 'not-staff' }; // unknown number → silently ignore

  if (emp.ambiguous) {
    // Same phone on 2+ staff docs — we can't attribute the check-in. Don't record; ask them to fix it.
    after(() => sendAttendanceText(session, digits, 'الرقم ده مسجّل لأكتر من موظف عندنا. كلّم الإدارة لتصحيح الرقم من فضلك.'));
    return { handled: true, reason: 'ambiguous-phone' };
  }

  if (!emp.tracked) {
    after(() =>
      sendAttendanceText(
        session,
        digits,
        'أهلاً! الرقم ده مخصّص لتسجيل حضور المصممين والمودريتور. لو محتاج حاجة كلّم الإدارة.',
      ),
    );
    return { handled: true, reason: 'not-tracked' };
  }

  const intent = classifyAttendanceIntent(payload.body || '');
  if (!intent) {
    // ── مش تسجيل حضور: يمكن يكون رد على عميل محوّل ─────────────────────────
    //
    // الترتيب هنا **مقصود ولازم يفضل**: كلمات الحضور بتتفحص الأول. لو التحويل
    // شاف الرسالة قبل التصنيف، كلمة زي «حاضر» كانت هتتبعت لعميل بدل ما تسجّل
    // حضور — وأسوأ حاجة ممكنة إن الموظف يفتكر إنه سجّل وهو مسجّلش.
    const body = (payload.body || '').trim();
    // ── حارس ضد إرسال غلطة إملائية لعميل ──────────────────────────────────
    //
    // الفرع ده بيشتغل لما التصنيف ما يعرفش الرسالة. مشكلته إن موظف بيكتب
    // «خاضر» بدل «حاضر» — أو أي كلمة حضور بغلطة — كانت رسالته **هتتبعت لعميل
    // حقيقي**، والنظام يأكدله «✅ اتبعتت لفلان». يعني كلمة داخلية تروح للعميل.
    //
    // كلمات الحضور كلها قصيرة وكلمة واحدة. رد حقيقي على عميل نادر جداً يكون
    // كلمة واحدة قصيرة كده، فبنرفض الحالة دي ونطلب توضيح بدل ما نخاطر.
    const words = body.split(/\s+/).filter(Boolean);
    const looksLikeCheckinTypo = words.length === 1 && body.length <= 12;
    if (looksLikeCheckinTypo) {
      after(() => sendAttendanceText(
        session, digits,
        `مش فاهم «${body}» 🤔\n\nلو قصدك تسجّل حضور اكتب: *حاضر*\n`
        + 'ولو بتردّ على عميل، ابعت رسالة كاملة أو ردّ من الداشبورد.',
      ));
      return { handled: true, reason: 'ambiguous-short-word' };
    }
    if (body) {
      const { relayReplyToClient } = await import('@/lib/whatsapp/owner-relay');
      const r = await relayReplyToClient({ uid: emp.uid, text: body })
        .catch((e) => { console.error('[owner-relay] reply failed', e); return null; });
      if (r?.ok) {
        // التأكيد بيعرض **النص اللي اتبعت** مش بس اسم العميل. الخطر الحقيقي هنا
        // إن المودريتور يكتب حاجة لخط الموظفين (رد على حاجة تانية) وهي تروح
        // لعميل من غير ما ياخد باله. عرض النص بيخلي الغلط يبان في ثانية ويلحق
        // يصلّحه، بدل ما يكتشفه بعدين من شكوى العميل.
        const echo = body.length > 60 ? `${body.slice(0, 60)}…` : body;
        after(() => sendAttendanceText(
          session, digits,
          `✅ اتبعت لـ${r.clientName}:\n«${echo}»\n\nلو ده مش قصدك، افتح الداشبورد وصحّح فورًا.`,
        ));
        return { handled: true, reason: 'relay-reply' };
      }
      if (r && r.reason === 'stale-target') {
        after(() => sendAttendanceText(
          session, digits,
          'آخر رسالة محوّلة ليك بقالها أكتر من 6 ساعات، فمبعتّهاش عشان ما تروحش لعميل غلط. افتح الداشبورد وردّ من هناك.',
        ));
        return { handled: true, reason: 'relay-stale' };
      }
      if (r && r.reason === 'send-failed') {
        after(() => sendAttendanceText(session, digits, '⚠️ الرسالة مااتبعتتش للعميل. جرّب من الداشبورد.'));
        return { handled: true, reason: 'relay-failed' };
      }
      if (r && r.reason === 'ambiguous') {
        // أكتر من عميل مستني رد. الإرسال هنا كان معناه رسالة عميل تروح لعميل غيره.
        after(() => sendAttendanceText(
          session, digits,
          `عندك أكتر من عميل مستني رد (${r.names.join('، ')}).\n\n`
          + 'مبعتّهاش عشان ما تروحش للعميل الغلط — افتح الداشبورد وردّ على كل واحد.',
        ));
        return { handled: true, reason: 'relay-ambiguous' };
      }
      // 'no-target' → مفيش عميل مستني رد منه؛ نكمل لرسالة المساعدة العادية.
    }
    after(() => sendAttendanceText(session, digits, buildHelpMessage(emp.name)));
    return { handled: true, reason: 'help' };
  }

  const nowMs = payload.timestamp ? payload.timestamp * 1000 : Date.now();
  const ymd = businessYmd(nowMs);
  const outcome = await recordCheckin(emp, intent, {
    ymd,
    providerMessageId: payload.id,
    rawText: payload.body || '',
    nowMs,
  });

  after(async () => {
    if (outcome.replyText) await sendAttendanceText(session, digits, outcome.replyText);
    if (outcome.notifyManagers) await notifyManagers(outcome.notifyManagers.title, outcome.notifyManagers.body, emp.uid);
    // The shift-start prompt (shift-checkin cron) now lands on this line too; a
    // check-in here is the «هدخل دلوقتي» answer and a planned leave is «إجازة
    // النهاردة» — settle today's pending shift record so it stops sitting at
    // 'pending' forever and a day-off still warns the rest of the shift.
    const shiftOutcome = intent === 'leave_planned' ? null : (intent === 'present_offline' || intent === 'present_online' || intent === 'present_generic') ? 'ready' : null;
    if (shiftOutcome) {
      const { settleShiftFromAttendance } = await import('@/lib/whatsapp/shift-checkin');
      await settleShiftFromAttendance(emp.uid, shiftOutcome);
    }
  });
  return { handled: true, reason: outcome.reason };
}

// ---- The reminder → absent sweep (called by the cron) ---------------------------
export interface SweepResult {
  ymd: string;
  skipped?: string;
  tracked?: number;
  reminded?: number;
  absented?: number;
}

export async function runAttendanceSweep(): Promise<SweepResult> {
  const nowMs = Date.now();
  const ymd = businessYmd(nowMs);
  if (ymd < ATTENDANCE_RULES_V4_FROM) return { ymd, skipped: 'before-v4' };

  // Cheap early-exit outside every shift/designer deadline window → NO Firestore reads.
  const config = await getShiftConfig();
  const settings = await getAttendanceSettings();
  // ⚠️ `systemEnabled` مقصود إنه **قفل فلوس** بس (الإعدادات بتوعد: «سجّل ونبّه من غير
  // خصم»). كان مربوط هنا كمان، فقفله كان بيوقّف تسجيل الغياب والتنبيهات كلها — يعني
  // المدير اللي بيقفله عشان يراقب الأول كان بيلاقي مفيش أي غياب اتسجّل يراقبه أصلاً.
  // القفل بيتطبّق على المبلغ في monthly-deductions مش هنا.
  if (settings.holidays.includes(ymd)) return { ymd, skipped: 'holiday' }; // أجازة رسمية للكل
  if (!sweepActive(nowMs, config, settings)) return { ymd, skipped: 'outside-window' };

  const { list: baseList } = await loadStaff(true);
  const overrides = await loadShiftOverrides(ymd);
  const list = baseList.map(staff => ({ ...staff, shiftSchedule: resolvedSchedule(staff.shiftSchedule, staff.uid, ymd, overrides) })); // fresh: pick up new hires / shift changes immediately
  // مين متوقّع منه شغل النهاردة أصلاً؟ الفلترة دي بقت **قبل** استعلام اليوم عن قصد:
  // إجازة الأسبوع بقت لكل موظف على حدة، فالخروج المبكر العام على «الجمعة» مابقاش
  // صح — وبدونه كنا هنعمل استعلام على employee_attendance كل دقيقة يوم الإجازة.
  const tracked = list.filter(
    (s) => s.tracked
      && (!s.startYmd || ymd >= s.startYmd)
      && !employeeDeadline(s.role, s.shiftSchedule, ymd, config, settings, s.weeklyOffDays).off,
  );
  if (tracked.length === 0) return { ymd, skipped: 'nobody-expected' };

  const db = getAdminDb();
  const snap = await db.collection(ATTENDANCE_COLLECTION).where('ymd', '==', ymd).get();
  const byUid = new Map<string, Record<string, unknown>>();
  snap.forEach((d) => {
    const data = d.data() as Record<string, unknown>;
    byUid.set(String(data.uid), data);
  });

  let reminded = 0;
  let absented = 0;

  for (const emp of tracked) {
    try {
      // off / ambiguous / before-start already filtered out above.
      const { deadlineMs } = employeeDeadline(emp.role, emp.shiftSchedule, ymd, config, settings, emp.weeklyOffDays);

      // Fast skip from the (stale) batch read to avoid a transaction per employee every tick.
      const doc = byUid.get(emp.uid);
      const status = doc?.status as EmployeeAttendanceStatus | undefined;
      if (status && TERMINAL.has(status)) continue; // already resolved
      const staleUntil = typeof doc?.lateExtendedUntilMs === 'number' ? (doc.lateExtendedUntilMs as number) : 0;
      if (nowMs < Math.max(deadlineMs + settings.graceMinutes * MIN, staleUntil)) continue; // not due for a nudge yet

      const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${emp.uid}`);

      // Authoritative decision INSIDE a transaction: re-read the doc so a check-in that landed
      // since the batch read (or a concurrent run) can't be clobbered. Reminder at grace-end,
      // absent at the cutoff (deadline + 2h) — between them the employee can still check in "late".
      const action = await db.runTransaction<'remind' | 'absent' | 'none'>(async (tx) => {
        const cur = await tx.get(ref);
        const d = cur.exists ? (cur.data() as Record<string, unknown>) : null;
        const st = d?.status as EmployeeAttendanceStatus | undefined;
        if (st && TERMINAL.has(st)) return 'none'; // present/leave/emergency/absent already
        const lu = typeof d?.lateExtendedUntilMs === 'number' ? (d.lateExtendedUntilMs as number) : 0;
        const graceEnd = Math.max(deadlineMs + settings.graceMinutes * MIN, lu);
        const cutoff = deadlineMs + settings.lateCutoffMinutes * MIN;
        const rMs = typeof d?.reminderSentAtMs === 'number' ? (d.reminderSentAtMs as number) : null;
        if (nowMs >= cutoff) {
          tx.set(ref, {
            uid: emp.uid, name: emp.name, role: emp.role, ymd, expectedMode: emp.mode, phone: emp.phoneNumber,
            status: 'absent', source: 'cron_absent',
            markedAbsentAt: Timestamp.fromMillis(nowMs), markedAbsentAtMs: nowMs, updatedAt: Timestamp.now(),
            history: FieldValue.arrayUnion({ at: Timestamp.fromMillis(nowMs), intent: 'cron_absent', status: 'absent', text: '' }),
          }, { merge: true });
          return 'absent';
        }
        if (nowMs >= graceEnd && !rMs) {
          tx.set(ref, {
            uid: emp.uid, name: emp.name, role: emp.role, ymd, expectedMode: emp.mode, phone: emp.phoneNumber,
            status: st ?? 'pending',
            reminderSentAt: Timestamp.fromMillis(nowMs), reminderSentAtMs: nowMs, updatedAt: Timestamp.now(),
          }, { merge: true });
          return 'remind';
        }
        return 'none';
      });

      // الواتساب بقى **اختياري**: التسجيل الأساسي بقى من الداش بورد، فلو رقم الواتساب
      // مش متظبط لازم الغياب والتنبيهات يفضلوا شغالين. الجملة `if (!ATTENDANCE_SESSION)
      // return` اللي كانت فوق كانت بتوقّف الكنس كله — يعني مفيش غياب بيتسجّل خالص.
      if (action === 'remind') {
        const sweepSession = await resolveAttendanceSession();
        if (sweepSession && emp.digits && !emp.ambiguous) await sendAttendanceText(sweepSession, emp.digits, buildReminderMessage(emp.name));
        await sendPushToUsers({
          userIds: [emp.uid],
          title: '⏰ سجّل حضورك',
          body: 'متنسيش تسجّل حضورك النهاردة من الداش بورد.',
          event: 'employee_absent',
          link: '/dashboard',
        });
        reminded++;
      } else if (action === 'absent') {
        const absentSession = await resolveAttendanceSession();
        if (absentSession && emp.digits && !emp.ambiguous) await sendAttendanceText(absentSession, emp.digits, confirmText('absent'));
        await notifyManagers('🚫 غياب موظف', `${emp.name} (${roleLabel(emp.role)}) اتسجّل غياب النهاردة بعد ما معملش حضور.`, emp.uid);
        absented++;
      }
    } catch (e) {
      console.error('[attendance-sweep] per-employee error', emp.uid, e);
    }
  }

  return { ymd, tracked: tracked.length, reminded, absented };
}
