// Server-only. ONE sender for every WhatsApp message to STAFF (moderators and the owner).
//
// ── ليه موجود ────────────────────────────────────────────────────────────────
// كل ميزة كانت بتبني نداء WAHA لوحدها: الحضور، والـSLA، وتحويل رسايل المشتري — ومسودة
// تنبيهات 6 أكتوبر كانت بتقرا حقل `personalWhatsApp` مش موجود وبتبعت من جلسة `default`.
// هنا:
//   · خط الموظفين بيتحل في مكان واحد (`resolveAttendanceSession` — بالرقم مش بالاسم القديم).
//   · كل محاولة بتتسجل في `staff_notifications_log` (ناجحة أو فاشلة وليه) عشان «التنبيه
//     ماوصلش» يبقى سؤال ليه إجابة.
//   · الفشل عمره ما بيرمي exception للي نادى: تنبيه ماينفعش يوقّع الشغلانة اللي طلعته.
// المرحلة 1 من DASHBOARD_V2_PLAN.md بتخلّي اختيار الرقم (اللي آخره 99) من الإعدادات.

import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { sendWahaText } from '@/lib/gateway/waha-client';
import { safeNormalizePhone } from '@/lib/phone';
import { resolveAttendanceSession } from '@/lib/attendance/resolve-session';

export const STAFF_NOTIFY_LOG = 'staff_notifications_log';

export type StaffSendFailure = 'no_phone' | 'no_staff_line' | 'send_failed';
export type StaffSendResult = { ok: true } | { ok: false; reason: StaffSendFailure };

export interface StaffSendMeta {
  /** What raised it, e.g. 'sla_warn', 'escalation_management'. */
  kind: string;
  /** Conversation / task id the alert is about. */
  ref?: string;
  /** Recipient staff uid when known. */
  uid?: string;
}

export async function sendStaffWhatsApp(
  phone: string | null | undefined,
  text: string,
  meta: StaffSendMeta,
): Promise<StaffSendResult> {
  const e164 = safeNormalizePhone(phone || undefined);
  let session: string | null = null;
  let result: StaffSendResult;

  if (!e164) {
    result = { ok: false, reason: 'no_phone' };
  } else {
    session = await resolveAttendanceSession();
    if (!session) {
      result = { ok: false, reason: 'no_staff_line' };
    } else {
      try {
        await sendWahaText(session, e164.replace(/\D/g, ''), text);
        result = { ok: true };
      } catch (err) {
        console.error('[staff-sender] send failed', meta.kind, meta.ref ?? '', err);
        result = { ok: false, reason: 'send_failed' };
      }
    }
  }

  // سجل إلحاقي صغير — الرقم متخبي غير آخر 4 أرقام.
  try {
    await getAdminDb().collection(STAFF_NOTIFY_LOG).add({
      kind: meta.kind,
      ref: meta.ref ?? null,
      uid: meta.uid ?? null,
      to: e164 ? `…${e164.slice(-4)}` : null,
      session,
      ok: result.ok,
      reason: result.ok ? null : result.reason,
      at: Timestamp.now(),
    });
  } catch {
    /* the log must never break an alert */
  }
  return result;
}

/** WhatsApp to the owner's escalation number (attendance settings → `slaOwnerWhatsapp`). */
export async function sendOwnerWhatsApp(text: string, meta: StaffSendMeta): Promise<StaffSendResult> {
  const { getAttendanceSettings } = await import('@/lib/attendance/settings-service');
  const settings = await getAttendanceSettings();
  return sendStaffWhatsApp(settings.slaOwnerWhatsapp, text, meta);
}
