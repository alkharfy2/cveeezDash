// إنذار لما رقم بوابة **كان شغّال** يخرج من واتساب — وقت ما يحصل، مش وقت ما حد يشتكي.
//
// ── ليه موجود ────────────────────────────────────────────────────────────────
// 19 سبتمبر 2026: رقم 63 عمل logout الساعة 4 الفجر (WAHA بعت session.status =
// SCAN_QR_CODE وسجّلناه في gateway_sessions)، وفضل كده لحد الليل — 39 رسالة من
// المودريتورز فشلت بـ«send failed» ومحدش عرف إن الرقم نفسه هو اللي واقع. الويب هوك
// كان بيكتب الحالة في Firestore وبس؛ مفيش حد بيبص على الصفحة دي إلا لو عارف إن
// فيه مشكلة. الرقم 501 (خط الحضور) خرج بنفس الطريقة بعدها بسبع ساعات.
//
// ── التصميم ──────────────────────────────────────────────────────────────────
// · الإنذار على **الانتقال** بس: WORKING → (SCAN_QR_CODE | FAILED | STOPPED).
//   رقم جديد لسه بيتضاف بيبدأ SCAN_QR_CODE من غير ما يكون WORKING قبلها → مفيش إنذار.
// · WAHA بيبعت session.status كل ~20 ثانية طول ما الجلسة مستنية QR، فآخر حالة
//   متخزّنة في الذاكرة (الحاوية على الـVPS طويلة العمر) — قراءة Firestore واحدة
//   لكل جلسة عند أول ظهور بعد إعادة تشغيل الحاوية، وبعدها صفر قراءات.
// · لو الحاوية اتعادت وهي الجلسة أصلاً واقعة: أول ظهور بيقرا الحالة القديمة
//   (واقعة) → مفيش انتقال → مفيش إنذار مكرر.
// · خنق 30 دقيقة لكل جلسة عشان الـWEBJS لما يقع ويرجع لوحده (FAILED → WORKING
//   في دقيقة) ما يبعتش سيل.
// · إنذار الرجوع (واقعة → WORKING) مرة واحدة، عشان اللي شاف الأول يعرف إنها اتحلت.
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { sendPushToUsers, getAdminUserIds } from '@/lib/push-fcm';

const ATTENTION_STATUSES = new Set(['SCAN_QR_CODE', 'FAILED', 'STOPPED', 'PASSKEY_REQUIRED']);
const RAISE_THROTTLE_MS = 30 * 60_000;
const NUMBERS_PAGE = '/dashboard/whatsapp/numbers';

/** الحالات اللي الرقم فيها **مش بيبعت ولا بيستقبل** ومحتاج حد من الإدارة. */
export function isAttentionStatus(status: string | null | undefined): boolean {
  return ATTENTION_STATUSES.has(String(status ?? '').toUpperCase());
}

interface Known { status: string | null; label: string | null }
const known = new Map<string, Known>();
const lastRaisedAt = new Map<string, number>();

/** للاختبارات — يمسح الذاكرة بين الحالات. */
export function _resetSessionAlertMemory(): void {
  known.clear();
  lastRaisedAt.clear();
}

async function rememberPrevious(session: string): Promise<Known> {
  const hit = known.get(session);
  if (hit) return hit;
  let prev: Known = { status: null, label: null };
  try {
    const snap = await getAdminDb().collection('gateway_sessions').doc(session).get();
    const d = (snap.data() || {}) as { status?: string | null; label?: string | null };
    prev = { status: d.status ?? null, label: d.label ?? null };
  } catch (e) {
    console.error('[session-alerts] previous status read failed', e);
  }
  known.set(session, prev);
  return prev;
}

function humanStatus(status: string | null): string {
  switch (status) {
    case 'SCAN_QR_CODE': return 'خرج من واتساب ومحتاج مسح QR تاني';
    case 'PASSKEY_REQUIRED': return 'محتاج تأكيد مفتاح المرور من الموبايل، من غير إعادة تشغيل أو إعادة ربط';
    case 'FAILED': return 'وقع (FAILED) ومحتاج إعادة تشغيل أو إعادة ربط';
    case 'STOPPED': return 'متوقف (STOPPED) ومحتاج تشغيل';
    default: return `حالته ${status ?? 'غير معروفة'}`;
  }
}

async function notifyAdmins(title: string, body: string, event: string, session: string, status: string | null): Promise<void> {
  const db = getAdminDb();
  const now = Timestamp.now();
  const [admins] = await Promise.all([
    getAdminUserIds(),
    // نفس السجل اللي مراقب الـVPS بيكتب فيه (/api/waha/health POST) — مكان واحد للتاريخ.
    db.collection('gateway_health_alerts').add({ event, message: body, session, status, at: now })
      .catch((e) => console.error('[session-alerts] history write failed', e)),
  ]);
  // جرس الداشبورد لكل أدمن + إشعار FCM (بدون event = بيوصل مهما كانت التفضيلات).
  await Promise.all([
    ...admins.map((uid) =>
      db.collection('notifications').add({
        userId: uid, title, message: body, type: 'system', link: NUMBERS_PAGE, isRead: false, createdAt: now,
      }).catch((e) => console.error('[session-alerts] bell write failed', e)),
    ),
    sendPushToUsers({ userIds: [], includeAdmins: true, title, body, link: NUMBERS_PAGE })
      .catch((e) => console.error('[session-alerts] push failed', e)),
  ]);
}

/**
 * يتنده من الويب هوك على كل `session.status`. بيقرر لوحده لو ده انتقال يستاهل إنذار.
 * ما بيرميش أبدًا — الويب هوك لازم يرجّع 200 مهما حصل هنا.
 */
export async function alertOnSessionTransition(session: string, status: string | null): Promise<void> {
  try {
    const prev = await rememberPrevious(session);
    const next = String(status ?? '').toUpperCase() || null;
    known.set(session, { status: next, label: prev.label });
    if (prev.status === next) return;

    const num = prev.label || session;
    const wasLive = prev.status === 'WORKING';
    const wasDown = isAttentionStatus(prev.status);

    if (wasLive && isAttentionStatus(next)) {
      const at = lastRaisedAt.get(session) ?? 0;
      if (Date.now() - at < RAISE_THROTTLE_MS) return;
      lastRaisedAt.set(session, Date.now());
      await notifyAdmins(
        `🔴 رقم البوابة ${num} خرج`,
        `رقم ${num} ${humanStatus(next)} — كل الردود على محادثاته هتفشل لحد ما يترجع من صفحة «أرقام وبراندات البوابة».`,
        'session_down',
        session,
        next,
      );
      return;
    }

    if (wasDown && next === 'WORKING') {
      await notifyAdmins(
        `✅ رقم البوابة ${num} رجع`,
        `رقم ${num} رجع متصل بواتساب والإرسال شغّال تاني.`,
        'session_up',
        session,
        next,
      );
    }
  } catch (e) {
    console.error('[session-alerts] failed (non-fatal)', e);
  }
}
