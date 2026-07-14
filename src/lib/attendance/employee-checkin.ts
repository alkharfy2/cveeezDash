// Server-only. Employee attendance check-in over the dedicated WAHA number.
//
// Flow:
//  - Employees text a DEDICATED WAHA number (ATTENDANCE_WAHA_SESSION). The WAHA
//    webhook routes those messages here (isolated from the customer pipeline).
//  - A known, tracked employee + a recognized Arabic keyword → we record the day's
//    status in `employee_attendance/{YYYY-MM-DD}_{uid}` and reply a free-form
//    confirmation (WAHA has no 24h window, so replies + reminders are always free).
//  - A 1–2-min sweep cron (runAttendanceSweep) marks whoever is past their deadline:
//    first a reminder, then (5 min later) 'absent' + manager/admin push alert.
//
// Deadlines (Cairo, per owner): office(أوف لاين)=10:00, remote(أون لاين)=09:00.
// Weekend: Friday only (no absence recorded). "مد ربع ساعة" pushes the deadline +15m.
import { after } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { safeNormalizePhone, samePhoneNumber } from '@/lib/phone';
import { businessYmd, businessWeekday, businessStartOfDayMsForYmd, BUSINESS_TZ } from '@/lib/tz';
import { normalizePhoneForConversationId, isLidJid } from '@/lib/gateway/normalize';
import { resolveLidToPhone, sendWahaText } from '@/lib/gateway/waha-client';
import { sendPushToUsers } from '@/lib/push-fcm';
import { classifyAttendanceIntent, type AttendanceIntent } from './keywords';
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

// Unified daily check-in deadline (Cairo) — mode is declared per-day now, so a single
// deadline for everyone (office/home) is simpler than the old 9/10 split.
export const CHECKIN_DEADLINE_HOUR = 10;
const LATE_EXTENSION_MIN = 15;          // مد ربع ساعة
const ABSENT_AFTER_REMINDER_MIN = 5;    // reminder → (5 min) → absent
const MIN = 60_000;
// The sweep only does real work in the morning window (deadlines 09:00/10:00 + "مد ربع ساعة"
// + 5-min absent). Outside [FROM, TO) Cairo it early-exits BEFORE any Firestore read, so an
// all-day every-2-min cron costs a timezone calc + return for the ~22 off-window hours.
const SWEEP_ACTIVE_FROM_HOUR = 8;
const SWEEP_ACTIVE_TO_HOUR = 12;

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
  tracked: boolean;
  ambiguous: boolean; // same phone number on 2+ staff docs → can't attribute a check-in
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

/** True if a WAHA session NAME is the dedicated attendance number. Used by the
 *  gateway backfill cron + the sessions list to EXCLUDE it from the customer
 *  pipeline (it must never surface as a customer channel/conversation). */
export function isAttendanceSessionName(name: string | null | undefined): boolean {
  return !!name && !!ATTENDANCE_SESSION && name === ATTENDANCE_SESSION;
}

// ---- Cached staff lookup (avoid a Firestore read on every inbound webhook) ------
let _staffCache: { at: number; list: StaffRef[]; byPhone: Map<string, StaffRef> } | null = null;
const STAFF_TTL_MS = 5 * MIN;

async function loadStaff(force = false): Promise<{ list: StaffRef[]; byPhone: Map<string, StaffRef> }> {
  if (!force && _staffCache && Date.now() - _staffCache.at < STAFF_TTL_MS) return _staffCache;
  const db = getAdminDb();
  const snap = await db.collection('users').where('role', 'in', STAFF_ROLES).get();
  const raw: StaffRef[] = [];
  const phoneCount = new Map<string, number>();
  snap.forEach((d) => {
    const u = d.data() as Record<string, unknown>;
    if (u.isActive === false) return;
    const e164 = safeNormalizePhone(u.phoneNumber as string | undefined);
    if (!e164) return;
    const ap = u.attendanceProfile as { mode?: string; track?: boolean; policy?: string } | undefined;
    const mode: WorkMode = ap?.mode === 'remote' ? 'remote' : 'office';
    const policy: AttendancePolicy = ap?.policy === 'office_only' ? 'office_only' : 'hybrid';
    const role = String(u.role);
    const autoTrack = role === 'moderator' || role === 'designer';
    const tracked = ap?.track === false ? false : ap?.track === true ? true : autoTrack;
    raw.push({
      uid: (u.uid as string) || d.id,
      name: (u.name as string) || 'زميلنا',
      role,
      phoneNumber: (u.phoneNumber as string) || '',
      e164,
      digits: e164.replace(/\D/g, ''),
      mode,
      policy,
      tracked,
      ambiguous: false,
    });
    phoneCount.set(e164, (phoneCount.get(e164) || 0) + 1);
  });
  // Flag duplicate phones so one staff doc can't silently shadow another (a shadowed
  // employee would otherwise be marked absent daily even while actively texting).
  const list: StaffRef[] = [];
  const byPhone = new Map<string, StaffRef>();
  for (const ref of raw) {
    ref.ambiguous = (phoneCount.get(ref.e164) || 0) > 1;
    list.push(ref);
    byPhone.set(ref.e164, ref); // on collision the last wins, but BOTH are flagged ambiguous
  }
  _staffCache = { at: Date.now(), list, byPhone };
  return _staffCache;
}

/** All actively-tracked employees (fresh read) — for the monthly penalty cron + reports. */
export async function getTrackedStaff(): Promise<TrackedEmployee[]> {
  const { list } = await loadStaff(true);
  return list
    .filter((s) => s.tracked && !s.ambiguous)
    .map((s) => ({ uid: s.uid, name: s.name, role: s.role, policy: s.policy }));
}

// ---- Deadlines / labels ---------------------------------------------------------
export function deadlineMsForYmd(ymd: string): number {
  return businessStartOfDayMsForYmd(ymd) + CHECKIN_DEADLINE_HOUR * 3_600_000;
}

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
    `⏰ صباح الخير يا ${name}، متنسيش تسجّل حضورك النهاردة.\n` +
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
  const db = getAdminDb();
  const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ctx.ymd}_${emp.uid}`);
  const snap = await ref.get();
  const existing = snap.exists ? (snap.data() as Record<string, unknown>) : null;

  // Redelivery of the same WAHA message → no-op (Meta/WAHA resend until 200).
  if (existing && existing.lastProviderMessageId === ctx.providerMessageId) {
    return { reason: 'duplicate' };
  }

  const now = Timestamp.now();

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

  // A minimal "touch" write: records the interaction + dedup id + history WITHOUT
  // changing an already-resolved status/source.
  const touch = { lastProviderMessageId: ctx.providerMessageId, updatedAt: now, history: FieldValue.arrayUnion(historyEntry) };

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
    // deadline still yields a real +15 min grace instead of an already-past extension.
    const until = Math.max(deadlineMsForYmd(ctx.ymd), prevUntil, ctx.nowMs) + LATE_EXTENSION_MIN * MIN;
    await ref.set(
      {
        ...base,
        status: 'late_extended',
        lateExtendedUntilMs: until,
        // Restart the reminder cycle against the new deadline.
        reminderSentAt: FieldValue.delete(),
        reminderSentAtMs: FieldValue.delete(),
        markedAbsentAt: FieldValue.delete(),
        markedAbsentAtMs: FieldValue.delete(),
      },
      { merge: true },
    );
    return { reason: 'late_extended', replyText: confirmText('late_extended') };
  }

  // Terminal present / leave / emergency.
  const wasAbsent = existing?.status === 'absent';
  const write: Record<string, unknown> = {
    ...base,
    status,
    checkInAt: (existing?.checkInAt as Timestamp | undefined) ?? now,
    markedAbsentAt: FieldValue.delete(),
    markedAbsentAtMs: FieldValue.delete(),
  };
  if (wasAbsent) write.lateCorrection = true;
  await ref.set(write, { merge: true });

  const outcome: CheckinOutcome = {
    reason: wasAbsent ? 'late-correction' : 'checked-in',
    replyText: confirmText(status),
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
}): Promise<{ status: EmployeeAttendanceStatus; wasLateCorrection: boolean }> {
  const db = getAdminDb();
  const nowMs = params.nowMs ?? Date.now();
  const ymd = businessYmd(nowMs);
  const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${params.uid}`);
  const snap = await ref.get();
  const existing = snap.exists ? (snap.data() as Record<string, unknown>) : null;
  const now = Timestamp.now();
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
    markedAbsentAt: FieldValue.delete(),
    markedAbsentAtMs: FieldValue.delete(),
    history: FieldValue.arrayUnion({ at: now, intent: params.source, status: params.status, text: '' }),
  };
  if (wasAbsent) write.lateCorrection = true;
  await ref.set(write, { merge: true });

  if (wasAbsent) {
    await notifyManagers(
      '↩️ حضور متأخر',
      `${params.name} (${roleLabel(params.role)}) كان متسجّل غياب النهاردة وسجّل حضوره دلوقتي (${statusLabel(params.status)}).`,
      params.uid,
    );
  }
  return { status: params.status, wasLateCorrection: wasAbsent };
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

  if (!ATTENDANCE_SESSION) return { ymd, skipped: 'not-configured' };
  if (businessWeekday(nowMs) === 'friday') return { ymd, skipped: 'friday' };

  // Cheap early-exit outside the morning window → NO Firestore reads on off-window ticks.
  const cairoHour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: BUSINESS_TZ, hour: '2-digit', hour12: false }).format(nowMs),
  );
  if (cairoHour < SWEEP_ACTIVE_FROM_HOUR || cairoHour >= SWEEP_ACTIVE_TO_HOUR) {
    return { ymd, skipped: 'outside-window' };
  }

  const { list } = await loadStaff(true); // fresh: pick up new hires / mode changes immediately
  const tracked = list.filter((s) => s.tracked);
  if (tracked.length === 0) return { ymd, skipped: 'no-tracked' };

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
      if (emp.ambiguous) continue; // duplicate phone — don't remind/absent (can't attribute)

      // Fast skip from the (stale) batch read to avoid a transaction per employee every tick.
      const doc = byUid.get(emp.uid);
      const status = doc?.status as EmployeeAttendanceStatus | undefined;
      if (status && TERMINAL.has(status)) continue; // already resolved
      const staleUntil = typeof doc?.lateExtendedUntilMs === 'number' ? (doc.lateExtendedUntilMs as number) : 0;
      if (nowMs < (staleUntil || deadlineMsForYmd(ymd))) continue; // not due yet

      const ref = db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${emp.uid}`);

      // Authoritative decision INSIDE a transaction: re-read the doc so a check-in that
      // landed since the batch read (or a concurrent cron run) can't be clobbered by a
      // stale 'absent' write. Firestore retries the txn on any concurrent modification.
      const action = await db.runTransaction<'remind' | 'absent' | 'none'>(async (tx) => {
        const cur = await tx.get(ref);
        const d = cur.exists ? (cur.data() as Record<string, unknown>) : null;
        const st = d?.status as EmployeeAttendanceStatus | undefined;
        if (st && TERMINAL.has(st)) return 'none'; // present/leave/emergency/absent already
        const lu = typeof d?.lateExtendedUntilMs === 'number' ? (d.lateExtendedUntilMs as number) : 0;
        if (nowMs < (lu || deadlineMsForYmd(ymd))) return 'none';
        const rMs = typeof d?.reminderSentAtMs === 'number' ? (d.reminderSentAtMs as number) : null;
        if (!rMs) {
          tx.set(ref, {
            uid: emp.uid, name: emp.name, role: emp.role, ymd, expectedMode: emp.mode, phone: emp.phoneNumber,
            status: st ?? 'pending',
            reminderSentAt: Timestamp.fromMillis(nowMs), reminderSentAtMs: nowMs, updatedAt: Timestamp.now(),
          }, { merge: true });
          return 'remind';
        }
        if (nowMs >= rMs + ABSENT_AFTER_REMINDER_MIN * MIN) {
          tx.set(ref, {
            uid: emp.uid, name: emp.name, role: emp.role, ymd, expectedMode: emp.mode, phone: emp.phoneNumber,
            status: 'absent', source: 'cron_absent',
            markedAbsentAt: Timestamp.fromMillis(nowMs), markedAbsentAtMs: nowMs, updatedAt: Timestamp.now(),
            history: FieldValue.arrayUnion({ at: Timestamp.fromMillis(nowMs), intent: 'cron_absent', status: 'absent', text: '' }),
          }, { merge: true });
          return 'absent';
        }
        return 'none';
      });

      if (action === 'remind') {
        await sendAttendanceText(ATTENDANCE_SESSION, emp.digits, buildReminderMessage(emp.name));
        await sendPushToUsers({
          userIds: [emp.uid],
          title: '⏰ سجّل حضورك',
          body: 'متنسيش تبعت حضورك على واتساب النهاردة.',
          event: 'employee_absent',
          link: '/dashboard',
        });
        reminded++;
      } else if (action === 'absent') {
        await sendAttendanceText(ATTENDANCE_SESSION, emp.digits, confirmText('absent'));
        await notifyManagers('🚫 غياب موظف', `${emp.name} (${roleLabel(emp.role)}) اتسجّل غياب النهاردة بعد ما معملش حضور.`, emp.uid);
        absented++;
      }
    } catch (e) {
      console.error('[attendance-sweep] per-employee error', emp.uid, e);
    }
  }

  return { ymd, tracked: tracked.length, reminded, absented };
}
