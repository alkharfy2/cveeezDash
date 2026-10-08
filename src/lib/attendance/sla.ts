// مخالفات تأخير الرد على العملاء.
//
// السياسة (قرار المالك، أغسطس 2026):
//   • بعد `slaWarnMinutes` من آخر رسالة داخلة بدون رد → تنبيه للموظف.
//   • بعد `slaEscalateMinutes` → تصعيد للإدارة (إشعار + واتساب) + **تسجيل مخالفة**.
//   • كل `slaViolationsPerPenalty` مخالفة في الشهر = خصم بقيمة `slaPenaltyAmount`.
//
// بيتحسب على المحادثات المسندة للموظف **هو بس**، والـAI مستثنى تماماً (بيشتغل 16:00–08:00
// لوحده، فمحاسبة الموظف على شغله كانت هتبقى محاسبة على حاجة مش بتاعته)، وبس لو الموظف
// **مسجّل حضور فعلاً النهاردة وعلى شيفته** — رسالة عميل الساعة 3 الفجر مش تأخير من حد.
//
// العدّ في مستند واحد لكل موظف لكل شهر (`sla_violations/{monthKey}_{uid}`) عن قصد:
// استعلام بشرطين كان هيحتاج فهرس مركّب يتنشر يدوي، والقراءة الشهرية بقت مستند واحد.
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from '@/lib/shift-service';
import { sendPushToUsers } from '@/lib/push-fcm';
import { sendOwnerWhatsApp, sendStaffWhatsApp } from '@/lib/notify/staff-sender';
import { getAttendanceSettings } from './settings-service';
import { ATTENDANCE_COLLECTION, type EmployeeAttendanceStatus } from './employee-checkin';

/**
 * الخطين الرسميين. برومبت ماستر دخل نموذج الملكية والتوزيع زي سيفيز (official-line.ts)،
 * فعميله المستني نفس الغلطة — ولينكه لازم يفتح على نفس الخط (`&channel=`).
 */
const SLA_LINES = [
  { collection: 'whatsapp_conversations', channelParam: '', label: '' },
  { collection: 'sales_whatsapp_conversations', channelParam: '&channel=promptmaster', label: ' · برومبت ماستر' },
] as const;

export const SLA_COUNTER_COLLECTION = 'sla_violations';
export const slaCounterId = (monthKey: string, uid: string) => `${monthKey}_${uid}`;

const MIN = 60_000;
const PRESENT: ReadonlySet<string> = new Set(['present_offline', 'present_online']);
/** أقصى عمر لرسالة لسه بنعتبرها «مستنية رد» — أقدم من كده بقت شغل مدير مش تنبيه لحظي. */
const MAX_AGE_MS = 6 * 60 * 60_000;
/** سقف المحادثات في اللفّة الواحدة — الأقدم الأول، فلفّة محدودة برضه بتتقدّم. */
const SCAN_LIMIT = 200;

export interface SlaSweepResult {
  skipped?: string;
  scanned?: number;
  warned?: number;
  escalated?: number;
}

interface SlaRecent {
  conversationId: string;
  clientName: string;
  waitedMinutes: number;
  atMs: number;
}

export async function runSlaSweep(): Promise<SlaSweepResult> {
  const settings = await getAttendanceSettings();
  if (!settings.slaEnabled) return { skipped: 'disabled' };

  const db = getAdminDb();
  const nowMs = Date.now();
  const ymd = businessYmd(nowMs);
  const monthKey = ymd.slice(0, 7);

  const warnMs = settings.slaWarnMinutes * MIN;
  const escalateMs = settings.slaEscalateMinutes * MIN;

  // مين على شيفته دلوقتي؟ بره الشيفت مفيش تأخير أصلاً.
  const config = await getShiftConfig();
  const { day, shift } = getCurrentShiftSlot(config);
  if (!shift) return { skipped: 'no-active-shift' };
  const onShift = new Set(await getOnShiftModerators(day, shift));
  if (onShift.size === 0) return { skipped: 'nobody-on-shift' };

  // ومين فيهم مسجّل حضور النهاردة؟ (قرار المالك: المحاسبة بس لو ماضية حضور)
  const attRefs = [...onShift].map((uid) => db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${uid}`));
  const attSnaps = attRefs.length > 0 ? await db.getAll(...attRefs) : [];
  const checkedIn = new Set<string>();
  attSnaps.forEach((s) => {
    if (!s.exists) return;
    const d = s.data() as { uid?: string; status?: EmployeeAttendanceStatus };
    if (d.uid && d.status && PRESENT.has(d.status)) checkedIn.add(d.uid);
  });
  if (checkedIn.size === 0) return { skipped: 'nobody-checked-in' };

  // أرقام الموظفين اللي هيوصلهم تنبيه واتساب — قراءة واحدة مجمّعة. الكمبيوتر مابيستقبلش
  // إشعارات الـpush، فالواتساب هو الطريقة الوحيدة اللي التنبيه بيوصل بيها فعلًا.
  const staffSnaps = await db.getAll(...[...checkedIn].map((uid) => db.collection('users').doc(uid)));
  const phoneOf = new Map(staffSnaps.map((s) => [s.id, String(s.data()?.phoneNumber || '')]));

  const total: Required<Pick<SlaSweepResult, 'scanned' | 'warned' | 'escalated'>> = { scanned: 0, warned: 0, escalated: 0 };
  for (const line of SLA_LINES) {
    const r = await sweepLine(line, { nowMs, warnMs, escalateMs, monthKey, checkedIn, phoneOf });
    total.scanned += r.scanned;
    total.warned += r.warned;
    total.escalated += r.escalated;
  }
  return total;
}

interface SweepContext {
  nowMs: number;
  warnMs: number;
  escalateMs: number;
  monthKey: string;
  checkedIn: ReadonlySet<string>;
  phoneOf: ReadonlyMap<string, string>;
}

/** لفّة خط رسمي واحد: تنبيه الموظف عند `slaWarnMinutes`، وتصعيد + مخالفة عند `slaEscalateMinutes`. */
async function sweepLine(
  line: (typeof SLA_LINES)[number],
  ctx: SweepContext,
): Promise<{ scanned: number; warned: number; escalated: number }> {
  const db = getAdminDb();
  // نفس الاستعلام المستخدم في shift-escalation (الفهرس موجود): محادثات نشطة آخر
  // رسالة فيها داخلة ومر عليها أكتر من مدة التنبيه.
  const convs = await db.collection(line.collection)
    .where('status', '==', 'active')
    .where('lastMessageDirection', '==', 'inbound')
    .where('lastMessageAt', '<', Timestamp.fromMillis(ctx.nowMs - ctx.warnMs))
    .where('lastMessageAt', '>', Timestamp.fromMillis(ctx.nowMs - MAX_AGE_MS))
    .orderBy('lastMessageAt', 'asc')
    .limit(SCAN_LIMIT)
    .get();

  let warned = 0;
  let escalated = 0;

  for (const conv of convs.docs) {
    try {
      const data = conv.data() as Record<string, unknown>;
      const owner = data.assignedModerator as string | undefined;

      // مسندة لموظف حقيقي، مش للـAI، والموظف على شيفته ومسجّل حضور.
      if (!owner || owner === 'AI') continue;
      if (data.assignedToAi === true) continue;
      if (!ctx.checkedIn.has(owner)) continue;

      const lastMs = (data.lastMessageAt as Timestamp | undefined)?.toMillis?.() ?? 0;
      if (lastMs <= 0) continue;
      const waited = ctx.nowMs - lastMs;
      const waitedMinutes = Math.round(waited / MIN);

      const clientName = (data.clientName as string) || (data.clientPhone as string) || 'عميل';
      const link = `/dashboard/whatsapp?conversation=${conv.id}${line.channelParam}`;

      if (waited >= ctx.escalateMs) {
        // العلامة بتتحط في معاملة على مستند المحادثة نفسه: كده لفّتين متوازيتين
        // (أو إعادة تشغيل الكرون) مش هيسجّلوا نفس المخالفة مرتين.
        const claimed = await db.runTransaction(async (tx) => {
          const cur = await tx.get(conv.ref);
          const c = cur.data() as Record<string, unknown> | undefined;
          if (!c) return false;
          if ((c.slaEscalatedForMs as number | undefined) === lastMs) return false;
          // لو حد رد في الوقت ده، آخر رسالة بقت صادرة → مفيش مخالفة.
          if (c.lastMessageDirection !== 'inbound') return false;
          tx.update(conv.ref, { slaEscalatedForMs: lastMs, slaEscalatedAt: Timestamp.now() });
          return true;
        });
        if (!claimed) continue;

        await recordViolation(ctx.monthKey, owner, String(data.assignedModeratorName || ''), {
          conversationId: conv.id,
          clientName,
          waitedMinutes,
          atMs: ctx.nowMs,
        });

        await sendPushToUsers({
          userIds: [owner],
          includeAdmins: true,
          title: `🚨 تصعيد: عميل مستني رد${line.label}`,
          body: `${clientName} مستني بقاله ${waitedMinutes} دقيقة — اتسجّلت مخالفة.`,
          conversationId: conv.id,
          event: 'whatsapp_escalation',
          link,
        });

        // فشل الواتساب مابيمنعش تسجيل المخالفة — اتسجّلت فوق، والمُرسِل مابيرميش.
        await sendOwnerWhatsApp(
          `🚨 تصعيد تأخير رد${line.label}\n` +
            `الموظف: ${String(data.assignedModeratorName || '') || 'غير محدد'}\n` +
            `العميل: ${clientName}\n` +
            `مستني: ${waitedMinutes} دقيقة\n` +
            `اتسجّلت مخالفة على الموظف.`,
          { kind: 'sla_escalation', ref: conv.id },
        );
        escalated++;
        continue;
      }

      // مرحلة التنبيه — للموظف هو بس (مش تصعيد لسه).
      const warnedFor = data.slaWarnedForMs as number | undefined;
      if (warnedFor === lastMs) continue;
      await conv.ref.update({ slaWarnedForMs: lastMs });
      await sendPushToUsers({
        userIds: [owner],
        title: `⏰ عميل مستني ردك${line.label}`,
        body: `${clientName} بقاله ${waitedMinutes} دقيقة من غير رد.`,
        conversationId: conv.id,
        event: 'whatsapp_escalation',
        link,
      });
      // نفس التنبيه على واتساب الموظف — ده اللي كانت مسودة 6 أكتوبر (post-reply-alerts)
      // عايزاه، بس من غير نظام موازي بيكرر التصعيد للإدارة.
      await sendStaffWhatsApp(
        ctx.phoneOf.get(owner),
        `⏰ عميل مستني ردك${line.label}\n` +
          `العميل: ${clientName}\n` +
          `بقاله: ${waitedMinutes} دقيقة من غير رد\n` +
          `افتح الداش بورد ورد عليه.`,
        { kind: 'sla_warn', ref: conv.id, uid: owner },
      );
      warned++;
    } catch (e) {
      console.error('[sla-sweep] per-conversation error', line.collection, conv.id, e);
    }
  }

  return { scanned: convs.size, warned, escalated };
}

/** أقصى عدد مخالفات محفوظة للعرض — العدّاد نفسه مش محدود. */
const RECENT_CAP = 20;

/**
 * عدّاد شهري لكل موظف + آخر عدد محدود من المخالفات للعرض.
 *
 * معاملة مش `arrayUnion`: المصفوفة لازم **تتقص**. شهر فيه مئات المخالفات كان هيكبّر
 * المستند لحد ما يقرّب من حد الميجابايت، وساعتها الكتابة بتفشل — يعني العدّاد نفسه
 * بيقف عن الشغل بالظبط في الشهر اللي محتاجينه فيه.
 */
async function recordViolation(
  monthKey: string,
  uid: string,
  name: string,
  item: SlaRecent,
): Promise<void> {
  const db = getAdminDb();
  const ref = db.collection(SLA_COUNTER_COLLECTION).doc(slaCounterId(monthKey, uid));
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const d = cur.exists ? (cur.data() as { count?: number; recent?: SlaRecent[] }) : null;
    const recent = Array.isArray(d?.recent) ? d.recent : [];
    tx.set(
      ref,
      {
        userId: uid,
        userName: name || null,
        monthKey,
        count: (Number(d?.count) || 0) + 1,
        updatedAt: Timestamp.now(),
        recent: [item, ...recent].slice(0, RECENT_CAP),
      },
      { merge: true },
    );
  });
}

/** عدد مخالفات موظف في شهر — قراءة مستند واحد، بدون فهرس. */
export async function readSlaCount(monthKey: string, uid: string): Promise<{ count: number; recent: SlaRecent[] }> {
  const snap = await getAdminDb().collection(SLA_COUNTER_COLLECTION).doc(slaCounterId(monthKey, uid)).get();
  if (!snap.exists) return { count: 0, recent: [] };
  const d = snap.data() as { count?: number; recent?: SlaRecent[] };
  const recent = Array.isArray(d.recent) ? [...d.recent].sort((a, b) => b.atMs - a.atMs).slice(0, 20) : [];
  return { count: Math.max(0, Number(d.count) || 0), recent };
}

