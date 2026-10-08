/**
 * لوحة المودريتورز — كل الأرقام اللي المالك بيحكم بيها على مودريتور في مكان واحد،
 * لشهر واحد، ومن نفس المصادر اللي المحاسبة والحضور بيصرفوا منها:
 *
 *   - الرسايل (= محادثات جديدة) وتكلفتها، واللي اتحوّلت لبيع واللي ضاعت
 *   - الردود وزمن الرد (من نفس تجميع /api/moderator-performance — rollup ليلي)
 *   - المهام والخدمات والفلوس اللي دخلت
 *   - الحضور والغياب وساعات الشاشة (employee_attendance — نفس مستندات الخصم)
 *   - المرتب: ثابت + عمولة شرايح + الخصومات (payroll.ts — نفس معادلة /api/my-earnings)
 *   - الربح/الخسارة له وللشركة
 *
 * قرارات المالك (سبتمبر 2026):
 *   - «رسالة» = محادثة جديدة (أي مصدر) بتكلفة ثابتة (leadCostEgp، افتراضي 15ج).
 *   - المحادثة تتنسب لصاحب البيع (ownerModerator) لو اتباعت، وإلا لآخر مسؤول.
 *   - «دخّلها» = بيع (مرحلة sold أو مهمة مدفوعة بنفس الرقم). «ضيّعها» = مرّ عليها
 *     lostAfterDays (افتراضي 7) من غير بيع. الباقي «معلّقة».
 *   - المصاريف النثرية = `salaries/{شهر}.additionalCosts` (اللي المحاسبة بتدخّله)
 *     موزّعة بالتساوي على المودريتورز الشغّالين.
 *   - المودريتور اللي نفّذ المهمة بنفسه (designerId = uid) بتتحسب في عمولته العادية
 *     بس — بتظهر هنا كعدّاد «نفّذها بنفسه».
 */
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { businessStartOfDayMsForYmd } from '@/lib/tz';
import { normalizePhoneNumberToE164 } from '@/lib/phone';
import { pipelineStage } from '@/lib/whatsapp/pipeline-stage';
import {
  buildUserPayout, applyAdjustment, applyEntries, getMonthModel, countsAsRevenue, isLivePayrollEntry,
  type MonthAggregates, type PayrollTask,
} from '@/lib/payroll';
import { resolveSalaryTypeForMonth, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { getShiftConfig } from '@/lib/shift-service';
import { computeEmployeeMonthSummary } from '@/lib/attendance/monthly-deductions';
import { aggregateModeratorRangeSmart, type ModRow } from '@/lib/server/moderator-stats';
import type { UserPayout, SalaryAdjustment, PayrollEntry } from '@/lib/types';

export const COCKPIT_SETTINGS_PATH = { collection: 'cockpit_settings', doc: 'config' } as const;
export interface CockpitSettings {
  /** تكلفة الرسالة (المحادثة الجديدة) بالجنيه — قرار المالك: 15. */
  leadCostEgp: number;
  /** بعد كام يوم من أول رسالة نعتبر المحادثة ضايعة لو ما اتباعتش. */
  lostAfterDays: number;
}
export const DEFAULT_COCKPIT_SETTINGS: CockpitSettings = { leadCostEgp: 15, lostAfterDays: 7 };

export type Channel = 'official' | 'gateway' | 'messenger';

export interface SourceRow { name: string; channel: Channel; leads: number; converted: number; lost: number }

export interface ModeratorCockpitRow {
  uid: string;
  name: string;
  isActive: boolean;
  salaryType: string;
  leads: {
    total: number; converted: number; lost: number; pending: number;
    official: number; gateway: number; messenger: number;
    sources: SourceRow[];
  };
  messages: {
    replied: number;          // genuine successful moderator sends across all four channels
    repliedOfficial: number;
    repliedSales: number;
    repliedGateway: number | null;
    repliedMessenger: number;
    conversationsWorked: number;
    assignedConversations: number;
    unansweredConversations: number;
    responseSamples: number;
    responseUnmeasured: number;
    medianResponseSec: number;
    p90ResponseSec: number;
    lateRate: number;         // نسبة مئوية 0..100 (نفس moderator-stats)
    ratingExcellent: number;
    ratingPoor: number;
    ratingTotal: number;
  };
  tasks: {
    count: number;            // مهام الشهر اللي هو مودريتورها
    done: number;
    services: number;         // عدد الخدمات داخل المهام
    selfExecuted: number;     // designerId == uid
    revenue: number;          // financialPaid على مهام الشهر (countsAsRevenue)
  };
  attendance: {
    expectedDays: number;
    presentDays: number;
    absentDays: number;
    /** أيام متوقّعة ولا اتسجّل فيها حضور ولا غياب (الكرون لسه ما علّمهاش / بروفايل ناقص). */
    unmarkedDays: number;
    onScreenHours: number;
  };
  /** null = المشاهد مش أدمن (المرتبات أدمن فقط — نفس صفحة المحاسبة). */
  pay: {
    fixed: number;
    commission: number;
    adjustments: number;      // تعديل يدوي + سلف/جزاءات/مكافآت (موجب أو سالب)
    final: number;            // اللي هيتصرف فعلًا
  } | null;
  /** متعطّل ولسه ملفه فيه مرتب ثابت (fixed > 0) — المحاسبة بتحسبه، فبنعلّم عليه بدل ما نخفيه. عمولة على مهام الشهر مش إنذار. */
  paidWhileInactive: boolean;
  economics: {
    leadCost: number;         // leads.total × leadCostEgp
    lostLeadCost: number;     // leads.lost × leadCostEgp
    miscShare: number | null; // null = مش أدمن
    net: number | null;       // revenue − pay.final − leadCost − miscShare (null = مش أدمن)
    revenuePerLead: number;
  };
}

export interface CockpitResponse {
  monthKey: string;
  range: { start: number; end: number };
  settings: CockpitSettings;
  statsSource: 'rollup' | 'live';
  moderators: ModeratorCockpitRow[];
  unattributed: { leads: number; converted: number; lost: number; leadCost: number };
  /** محادثات بوابة صادرة (حملة/متابعة من التليفون/تواصل بارد) والعميل عمره ما كتب — مستبعدة من الرسايل. */
  campaignBlasts: number;
  /** نفس العميل (رقم واحد) فتح أكتر من محادثة في الشهر (قناتين مثلًا) — بتتحسب رسالة واحدة. */
  duplicateConversations: number;
  company: {
    revenue: number;              // كل مهام الشهر المدفوعة (مودريتورز + غيرهم)
    leads: number;
    leadCost: number;             // كل الرسايل × leadCostEgp
    adSpendSaved: number | null;  // الإعلان الفعلي المحفوظ في المحاسبة (شامل الضريبة) — للمقارنة
    miscExpenses: number;
    moderatorPay: number | null;  // null = مش أدمن
    designerPay: number | null;
    net: number | null;           // revenue − moderatorPay − designerPay − leadCost − misc
    netUsingActualAds: number | null;
    salariesFinalized: boolean;
  };
  /** هل المشاهد أدمن (بيشوف المرتبات والصافي)؟ */
  payVisible: boolean;
}

// ── helpers ─────────────────────────────────────────────────────────────────

function toMs(v: unknown): number {
  const t = v as { toMillis?: () => number; seconds?: number; _seconds?: number } | null | undefined;
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}
const digits = (p: unknown) => String(p || '').replace(/\D/g, '');
// مفتاح مطابقة الرقم بين المهمة والمحادثة. المهام نصها متسجّل بالصيغة المحلية
// (01xxxxxxxxx — 37 من 72 مهمة مدفوعة في سبتمبر 2026) بينما معرّف المحادثة 201xxxxxxxxx،
// فمطابقة الأرقام الخام كانت بتفوّت نص البيعات. نفس المطبّع اللي بيستخدمه الويبهوك.
const phoneKey = (p: unknown): string => {
  const raw = String(p || '');
  try { return digits(normalizePhoneNumberToE164(raw) || raw); } catch { return digits(raw); }
};
// select(): مستندات المحادثات تقيلة (سجلات المتابعة، الحملة، الإحالة…) — بنجيب الحقول اللي
// بنحسب بيها بس. القراءة بتتحسب برضه، لكن نقل البيانات بيقل لأكتر من النص.
const CONV_FIELDS = [
  'assignedModerator', 'ownerModerator', 'ownerLocked', 'tags', 'optedOut', 'lastMessageAt', 'hasReceivedQuote',
  'lastHumanReplyAt', 'firstResponseAt', 'firstMessageAt', 'campaign', 'source', 'entryPoint', 'clientPhone',
  'channelNumberDisplay', 'brandId', 'lastMessageDirection', 'messageCount', 'transferredFrom', 'transferredAt',
  // stageOverride: حكم المودريتور (استرجاع = lost) — pipelineStage بيغلّبه، فلازم يتقري.
  // isInServiceWindow: بيتكتب مع أي رسالة واردة على البوابة (ومع الصادر من التليفون) — غيابه = عمر العميل ما كتب.
  'stageOverride', 'isInServiceWindow',
];
const SOURCE_LABEL: Record<string, string> = { unknown: 'غير معروف', organic: 'مباشر/بحث', referral: 'إحالة', website: 'الموقع', direct: 'مباشر' };
const round = (n: number) => Math.round(n * 100) / 100;

/** حدود الشهر بتوقيت القاهرة (نفس المحاسبة). */
export function monthRange(monthKey: string): { start: number; end: number; y: number; m: number } {
  const [y, m] = monthKey.split('-').map(Number);
  const start = businessStartOfDayMsForYmd(`${monthKey}-01`);
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  const end = businessStartOfDayMsForYmd(`${ny}-${String(nm).padStart(2, '0')}-01`);
  return { start, end, y, m };
}

export async function loadCockpitSettings(db: Firestore): Promise<CockpitSettings> {
  const snap = await db.collection(COCKPIT_SETTINGS_PATH.collection).doc(COCKPIT_SETTINGS_PATH.doc).get();
  const d = (snap.data() || {}) as Partial<CockpitSettings>;
  return {
    leadCostEgp: Number.isFinite(d.leadCostEgp) && (d.leadCostEgp as number) >= 0 ? (d.leadCostEgp as number) : DEFAULT_COCKPIT_SETTINGS.leadCostEgp,
    lostAfterDays: Number.isFinite(d.lostAfterDays) && (d.lostAfterDays as number) >= 1 ? (d.lostAfterDays as number) : DEFAULT_COCKPIT_SETTINGS.lostAfterDays,
  };
}

type UserDoc = EmployeeConfigInput & {
  name?: string; email?: string; customPercentage?: number | null; fixedSalary?: number;
};

// ── main ────────────────────────────────────────────────────────────────────

export async function buildModeratorCockpit(db: Firestore, monthKey: string, nowMs = Date.now()): Promise<CockpitResponse> {
  const { start, end, y, m } = monthRange(monthKey);
  const startTs = Timestamp.fromMillis(start);
  const endTs = Timestamp.fromMillis(end);
  // الشهر الجاري ينتهي "دلوقتي" في تجميع الرسايل عشان ما نقراش يوم لسه ما حصلش.
  const statsEnd = Math.min(end - 1, nowMs);

  const [settings, usersSnap, tasksSnap, offConvSnap, salesConvSnap, gwConvSnap, msgrConvSnap, attSnap, salarySnap, entriesSnap, attendanceSettings, stats, shiftConfig] = await Promise.all([
    loadCockpitSettings(db),
    db.collection('users').where('role', 'in', ['moderator', 'designer']).get(),
    db.collection('tasks').where('createdAt', '>=', startTs).where('createdAt', '<', endTs)
      .select('financialPaid', 'services', 'clientFeedback', 'status', 'moderatorId', 'designerId', 'clientPhone', 'conversationId', 'createdAt').get(),
    db.collection('whatsapp_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<', endTs)
      .select(...CONV_FIELDS).get(),
    db.collection('sales_whatsapp_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<', endTs)
      .select(...CONV_FIELDS).get(),
    db.collection('gateway_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<', endTs)
      .select(...CONV_FIELDS).get(),
    // ماسنجر: قناة تالتة (~20 محادثة/شهر) — «رسالة من أي مصدر» بتكلّف نفس الـ 15ج. مفيش تعيين
    // مودريتور على ماسنجر فبتطلع «غير منسوبة» لحد ما تتباع بمهمة بنفس الرقم.
    db.collection('messenger_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<', endTs)
      .select(...CONV_FIELDS).get(),
    db.collection('employee_attendance').where('ymd', '>=', `${monthKey}-01`).where('ymd', '<=', `${monthKey}-31`).get(),
    db.collection('salaries').doc(monthKey).get(),
    db.collection('payroll_entries').where('monthKey', '==', monthKey).get(),
    getAttendanceSettings(),
    aggregateModeratorRangeSmart(db, start, statsEnd),
    getShiftConfig(),
  ]);

  // ── الناس ──
  const users = new Map<string, UserDoc>();
  usersSnap.forEach((d) => users.set(d.id, { uid: d.id, ...(d.data() as Omit<UserDoc, 'uid'>) }));
  const moderatorUids = [...users.values()].filter((u) => u.role === 'moderator').map((u) => u.uid);

  // ── المهام ──
  type TaskRow = PayrollTask & { id: string; paid: number; status: string; moderatorId: string; designerId: string; phone: string; conversationId: string; servicesCount: number; createdAtMs: number };
  const tasks: TaskRow[] = tasksSnap.docs.map((d) => {
    const t = d.data() as Record<string, unknown>;
    const services = Array.isArray(t.services) ? (t.services as unknown[]) : [];
    return {
      id: d.id,
      paid: Number(t.financialPaid) || 0,
      financialPaid: Number(t.financialPaid) || 0,
      services,
      clientFeedback: (t.clientFeedback as { rating?: number }) || null,
      // عمولة الشرايح بتتحدد بترتيب المهمة في الشهر — من غير الختم ده الترتيب = ترتيب الاستعلام.
      createdAtMs: toMs(t.createdAt),
      status: String(t.status || ''),
      // moderatorId بس — نفس المحاسبة (buildUserPayout بتفلتر على t.moderatorId). التجميع الليلي
      // بيرجع لـ createdBy لما moderatorId فاضي، لكن الإيراد هنا لازم يساوي رقم المحاسبة بالحرف.
      moderatorId: String(t.moderatorId || ''),
      designerId: String(t.designerId || ''),
      phone: phoneKey(t.clientPhone),
      conversationId: String(t.conversationId || ''),
      servicesCount: services.length,
    };
  });
  const paidTasks = tasks.filter((t) => countsAsRevenue({ financialPaid: t.paid, status: t.status }));
  // مين مودريتور المهمة المدفوعة لكل رقم/محادثة — البيع يتنسب لصاحب الفلوس.
  const paidModByPhone = new Map<string, string>();
  const paidModByConv = new Map<string, string>();
  for (const t of paidTasks) {
    if (t.phone && !paidModByPhone.has(t.phone)) paidModByPhone.set(t.phone, t.moderatorId);
    if (t.conversationId && !paidModByConv.has(t.conversationId)) paidModByConv.set(t.conversationId, t.moderatorId);
  }

  // ── الرسايل (المحادثات الجديدة) ──
  const lostAfterMs = settings.lostAfterDays * 86_400_000;
  type Lead = { uid: string; channel: Channel; source: string; converted: boolean; lost: boolean; phone: string; firstMs: number; engaged: boolean };
  const candidates: Lead[] = [];
  // رسايل حملات البوابة اللي محدش رد عليها: مستند محادثة اتعمل لأن إحنا بعتنا، مش لأن
  // عميل كتب — مش «رسالة جاية» ولا بتكلّف 15ج. على الإنتاج (سبتمبر 2026) كانت نص
  // المحادثات الجديدة (755 من 1510)، كلها رسالة واحدة خارجة من غير رد.
  let campaignBlasts = 0;
  const pushLead = (id: string, c: Record<string, unknown>, channel: Channel) => {
    if (channel === 'gateway') {
      const engaged = !!c.assignedModerator || !!c.ownerModerator || c.lastMessageDirection === 'inbound';
      // العميل كتب ولو مرة؟ (isInServiceWindow بيتكتب مع الوارد؛ الصادر من الداشبورد ما بيكتبوش)
      const clientEverWrote = c.isInServiceWindow === true || c.lastMessageDirection === 'inbound';
      // رسالة واحدة **واردة** من غير رد = رسالة ضايعة حقيقية مش حملة — ما تتستبعدش.
      const singleOutbound = (Number(c.messageCount) || 0) <= 1 && c.lastMessageDirection !== 'inbound';
      if (!engaged || !clientEverWrote || singleOutbound) { campaignBlasts++; return; }
    }
    const owner = String(c.ownerModerator || '');
    // «آخر مسؤول» = اللي كان ماسك المحادثة **في الشهر ده**: كرون التحويل بينقل محادثات
    // المتعطّلين لناس شغّالين دلوقتي، فلو التحويل حصل بعد الشهر يبقى صاحبها وقتها هو
    // transferredFrom (آخر قفزة بس هي اللي متسجّلة — كفاية لحالة التعطيل الشائعة).
    // من غير ده أغسطس كان بيطلّع أعلى بيّاعة (متعطّلة) بصفر رسايل، والمعيّنين الجداد بـ160.
    const transferredAfterMonth = toMs(c.transferredAt) >= end && !!c.transferredFrom;
    const assigned = transferredAfterMonth ? String(c.transferredFrom) : String(c.assignedModerator || '');
    const stage = pipelineStage(c as Parameters<typeof pipelineStage>[0], nowMs);
    const phone = channel === 'official' ? phoneKey(id) : phoneKey(c.clientPhone);
    const taskOwner = paidModByConv.get(id) || (phone ? paidModByPhone.get(phone) : undefined) || '';
    const converted = stage === 'sold' || !!taskOwner;
    // «ضاعت» = مرّت المهلة، أو المرحلة نفسها بتقول خسارة (استرجاع/إيقاف رسايل/سكوت 30 يوم) — ما نستناش المهلة.
    const lost = !converted && (stage === 'lost' || nowMs - toMs(c.firstMessageAt) > lostAfterMs);
    const camp = c.campaign as { campaignName?: string; adName?: string } | undefined;
    const source = channel === 'official'
      ? (camp?.campaignName || camp?.adName || (c.source === 'ad' || c.entryPoint === 'ctwa' ? 'إعلان (غير محدد)' : SOURCE_LABEL[String(c.source || '')] || String(c.source || 'مباشر')))
      : channel === 'messenger' ? 'ماسنجر'
        : String(c.channelNumberDisplay || c.brandId || 'البوابة');
    // البيع يتنسب لصاحب المهمة المدفوعة (الفلوس)، وإلا لصاحب البيع المسجّل، وإلا لآخر مسؤول.
    candidates.push({
      uid: converted ? (taskOwner || owner || assigned) : (assigned || owner), channel, source, converted, lost,
      phone, firstMs: toMs(c.firstMessageAt), engaged: !!(owner || assigned),
    });
  };
  offConvSnap.forEach((d) => pushLead(d.id, d.data() as Record<string, unknown>, 'official'));
  salesConvSnap.forEach((d) => pushLead(d.id, d.data() as Record<string, unknown>, 'official'));
  for (const d of gwConvSnap.docs) pushLead(d.id, d.data() as Record<string, unknown>, 'gateway');
  for (const d of msgrConvSnap.docs) pushLead(d.id, d.data() as Record<string, unknown>, 'messenger');

  // نفس الرقم في أكتر من محادثة في الشهر (رسمي + بوابة، أو رقمين بوابة) = عميل واحد ورسالة واحدة،
  // وبيع واحد — مش اتنين. أغسطس 2026: 15 محادثة مكرّرة، 5 منها كانت بتتحسب بيعتين لنفس العميل.
  // بنحتفظ بالمحادثة اللي ليها مسؤول (عشان النسبة ما تضيعش)، وعند التعادل الأقدم.
  const byPhone = new Map<string, Lead>();
  const leads: Lead[] = [];
  let duplicateConversations = 0;
  for (const l of [...candidates].sort((a, b) => Number(b.engaged) - Number(a.engaged) || a.firstMs - b.firstMs)) {
    if (!l.phone) { leads.push(l); continue; }
    const kept = byPhone.get(l.phone);
    if (!kept) { byPhone.set(l.phone, l); leads.push(l); continue; }
    duplicateConversations++;
    // البيع المسجّل على المحادثة المكرّرة (ownerLocked من غير مهمة بنفس الرقم) ما يضيعش — وصاحبه معاه.
    if (l.converted && !kept.converted) {
      kept.converted = true; kept.lost = false;
      // القناة والمصدر بتوع البيعة هما اللي يتسجّلوا — مش بتوع المحادثة اللي ما اتباعتش.
      if (l.uid) { kept.uid = l.uid; kept.channel = l.channel; kept.source = l.source; }
    }
    // «ضاعت» بتتحسب من أول ما العميل ظهر — لو المحتفظ بيها أحدث، خد الأقدم كبداية.
    if (l.firstMs && (!kept.firstMs || l.firstMs < kept.firstMs)) { kept.firstMs = l.firstMs; kept.lost = !kept.converted && nowMs - l.firstMs > lostAfterMs; }
  }

  // ── الحضور ──
  // الحضور: نفس محرّك صفحة الحضور والخصومات (computeEmployeeMonthSummary) عشان «المتوقّع»
  // يطلع من جدول الشيفت والإجازات، مش من عدد المستندات اللي الكرون لحق يعلّمها.
  // مستندات الشهر متقرية أصلًا في استعلام واحد وبتتمرّر preloadedDays فمفيش قراءة تانية.
  const PRESENT = new Set(['present_offline', 'present_online']);
  const daysByUid = new Map<string, Array<Record<string, unknown>>>();
  attSnap.forEach((d) => {
    const a = d.data() as Record<string, unknown>;
    const uid = String(a.uid || d.id.split('_')[1] || '');
    if (uid) daysByUid.set(uid, [...(daysByUid.get(uid) ?? []), { ...a, ymd: a.ymd || d.id.split('_')[0] }]);
  });
  const attendanceFor = async (u: UserDoc) => {
    const days = daysByUid.get(u.uid) ?? [];
    const present = days.filter((a) => PRESENT.has(String(a.status || ''))).length;
    let absent = days.filter((a) => a.status === 'absent').length;
    let expected = present + absent;
    // الجدول بيحدد «المتوقّع» للموظف الشغّال بس — المتعطّل جدوله القديم لسه في ملفه وكان
    // بيطلّعه «متوقّع 11 يوم» وهو مش في الشركة أصلًا.
    if (u.isActive !== false) {
      try {
        const sum = await computeEmployeeMonthSummary({ user: u, monthKey, settings: attendanceSettings, shiftConfig, preloadedDays: days });
        expected = Math.max(sum.expectedDays, expected);
        absent = Math.max(sum.deductions.totals.absentCount, absent);
      } catch { /* بروفايل ناقص → نعرض المستندات زي ما هي */ }
    }
    const onScreenMin = days.reduce((s, a) => s + (Number(a.onScreenMinutes) || 0), 0);
    return { present, absent, onScreenMin, expected, unmarked: Math.max(0, expected - present - absent) };
  };

  // ── المرتبات: نفس معادلة /api/my-earnings بالحرف ──
  const salaryData = salarySnap.exists ? (salarySnap.data() as {
    advertisingCost?: number; additionalCosts?: number; finalized?: boolean;
    adjustments?: Record<string, SalaryAdjustment>;
    designerPayouts?: Record<string, UserPayout>; moderatorPayouts?: Record<string, UserPayout>;
  }) : null;
  const model = getMonthModel(y, m);
  const totalMonthRevenue = paidTasks.reduce((s, t) => s + t.paid, 0);
  const adCostRaw = salaryData ? (Number(salaryData.advertisingCost) || 0) : 0;
  const additionalCosts = Math.max(0, Number(salaryData?.additionalCosts) || 0);
  const totalCostPool = adCostRaw * (1 + model.vatRate) + additionalCosts;
  const agg: MonthAggregates = {
    totalMonthRevenue, totalCostPool,
    adCostPerTask: paidTasks.length > 0 ? totalCostPool / paidTasks.length : 0,
    isLoss: totalMonthRevenue - totalCostPool < 0,
    model,
  };
  const entriesByUid = new Map<string, PayrollEntry[]>();
  entriesSnap.forEach((d) => {
    const e = { id: d.id, ...(d.data() as Omit<PayrollEntry, 'id'>) };
    if (!isLivePayrollEntry(e)) return; // ملغي: محفوظ للتاريخ ومبلغه صفر
    entriesByUid.set(e.userId, [...(entriesByUid.get(e.userId) ?? []), e]);
  });
  const payoutFor = (u: UserDoc, role: 'designer' | 'moderator'): UserPayout => {
    const joinKey = role === 'designer' ? 'designerId' : 'moderatorId';
    const userTasks = paidTasks.filter((t) => t[joinKey] === u.uid);
    const resolved = resolveSalaryTypeForMonth({ ...u, role }, monthKey);
    const frozen = salaryData?.finalized === true
      ? (role === 'designer' ? salaryData.designerPayouts?.[u.uid] : salaryData.moderatorPayouts?.[u.uid])
      : undefined;
    const base = frozen ?? buildUserPayout({
      userId: u.uid, userName: u.name || u.email || u.uid, role, userTasks,
      customPercentage: u.customPercentage, salaryType: resolved.salaryType, fixedSalary: resolved.fixedSalary,
      commissionTiers: attendanceSettings.commissionTiers, commissionMode: attendanceSettings.commissionMode, agg,
    });
    return applyEntries(applyAdjustment(base, salaryData?.adjustments?.[u.uid]), entriesByUid.get(u.uid) ?? []);
  };

  // ── الصفوف ──
  const statsByUid = new Map<string, ModRow>(stats.moderators.map((r) => [r.uid, r]));
  const activeModCount = Math.max(1, moderatorUids.filter((uid) => users.get(uid)?.isActive !== false).length);
  const miscShare = additionalCosts / activeModCount;

  let moderatorPay = 0;
  const attByUid = new Map(await Promise.all(moderatorUids.map(async (uid) => [uid, await attendanceFor(users.get(uid)!)] as const)));
  const rows: ModeratorCockpitRow[] = moderatorUids.map((uid) => {
    const u = users.get(uid)!;
    const myLeads = leads.filter((l) => l.uid === uid);
    const sources = new Map<string, SourceRow>();
    for (const l of myLeads) {
      const key = `${l.channel}|${l.source}`;
      const s = sources.get(key) ?? { name: l.source, channel: l.channel, leads: 0, converted: 0, lost: 0 };
      s.leads++; if (l.converted) s.converted++; if (l.lost) s.lost++;
      sources.set(key, s);
    }
    const myTasks = tasks.filter((t) => t.moderatorId === uid);
    const revenue = paidTasks.filter((t) => t.moderatorId === uid).reduce((s, t) => s + t.paid, 0);
    const st = statsByUid.get(uid);
    const a = attByUid.get(uid) ?? { present: 0, absent: 0, onScreenMin: 0, expected: 0, unmarked: 0 };
    const payout = payoutFor(u, 'moderator');
    const fixed = payout.isFixedPlusCommission || payout.isFixedSalary ? (payout.fixedBase ?? resolveSalaryTypeForMonth({ ...u, role: 'moderator' }, monthKey).fixedSalary) : 0;
    const commission = payout.isFixedPlusCommission ? (payout.commission ?? 0) : (payout.isFixedSalary ? 0 : (payout.baseSalary ?? payout.salary));
    const final = payout.salary;
    moderatorPay += final;
    const converted = myLeads.filter((l) => l.converted).length;
    const lost = myLeads.filter((l) => l.lost).length;
    const leadCost = myLeads.length * settings.leadCostEgp;
    return {
      uid, name: u.name || u.email || uid, isActive: u.isActive !== false, salaryType: String(u.salaryType || 'percentage'),
      paidWhileInactive: u.isActive === false && fixed > 0,
      leads: {
        total: myLeads.length, converted, lost, pending: myLeads.length - converted - lost,
        official: myLeads.filter((l) => l.channel === 'official').length,
        gateway: myLeads.filter((l) => l.channel === 'gateway').length,
        messenger: myLeads.filter((l) => l.channel === 'messenger').length,
        sources: [...sources.values()].sort((x, z) => z.leads - x.leads),
      },
      messages: {
        replied: st?.msgsReplied ?? 0,
        repliedOfficial: st?.msgsOfficial ?? 0,
        repliedSales: st?.msgsSales ?? 0,
        repliedGateway: st?.msgsGateway ?? 0,
        repliedMessenger: st?.msgsMessenger ?? 0,
        conversationsWorked: st?.conversations ?? 0,
        assignedConversations: st?.assignedConversations ?? 0,
        unansweredConversations: st?.unansweredConversations ?? 0,
        responseSamples: st?.respCount ?? 0,
        responseUnmeasured: st?.responseUnmeasured ?? 0,
        medianResponseSec: st?.medianResponseSec ?? 0,
        p90ResponseSec: st?.p90ResponseSec ?? 0,
        lateRate: st?.lateRate ?? 0,
        ratingExcellent: st?.ratingExcellent ?? 0,
        ratingPoor: st?.ratingPoor ?? 0,
        ratingTotal: st?.ratingTotal ?? 0,
      },
      tasks: {
        count: myTasks.length,
        done: myTasks.filter((t) => t.status === 'done').length,
        services: myTasks.reduce((s, t) => s + t.servicesCount, 0),
        selfExecuted: myTasks.filter((t) => t.designerId === uid).length,
        revenue: round(revenue),
      },
      attendance: {
        expectedDays: a.expected, presentDays: a.present, absentDays: a.absent, unmarkedDays: a.unmarked,
        onScreenHours: round(a.onScreenMin / 60),
      },
      pay: {
        fixed: round(fixed), commission: round(commission),
        adjustments: round(final - fixed - commission),
        final: round(final),
      } as ModeratorCockpitRow['pay'],
      economics: {
        leadCost: round(leadCost),
        lostLeadCost: round(lost * settings.leadCostEgp),
        miscShare: round(miscShare) as number | null,
        net: round(revenue - final - leadCost - miscShare) as number | null,
        revenuePerLead: myLeads.length ? round(revenue / myLeads.length) : 0,
      },
    };
  });

  // مصممين — عشان صافي الشركة يبقى حقيقي مش مودريتورز بس
  let designerPay = 0;
  for (const u of users.values()) if (u.role === 'designer') designerPay += payoutFor(u, 'designer').salary;

  const modSet = new Set(moderatorUids);
  const unLeads = leads.filter((l) => !modSet.has(l.uid));
  const totalLeadCost = leads.length * settings.leadCostEgp;
  const adSpendSaved = salaryData && adCostRaw > 0 ? round(adCostRaw * (1 + model.vatRate)) : null;

  return {
    monthKey,
    range: { start, end },
    settings,
    statsSource: stats.source,
    // مودريتور متعطّل ومالوش أي أثر في الشهر = صف أصفار بيغرّق الجدول (25 صف على الإنتاج).
    moderators: rows
      .filter((r) => r.isActive || r.leads.total || r.tasks.count || r.messages.replied || r.attendance.presentDays || r.attendance.absentDays || (r.pay?.final ?? 0))
      .sort((a, b) => (b.economics.net ?? 0) - (a.economics.net ?? 0)),
    campaignBlasts,
    duplicateConversations,
    unattributed: {
      leads: unLeads.length,
      converted: unLeads.filter((l) => l.converted).length,
      lost: unLeads.filter((l) => l.lost).length,
      leadCost: round(unLeads.length * settings.leadCostEgp),
    },
    company: {
      revenue: round(totalMonthRevenue),
      leads: leads.length,
      leadCost: round(totalLeadCost),
      adSpendSaved,
      miscExpenses: round(additionalCosts),
      moderatorPay: round(moderatorPay),
      designerPay: round(designerPay),
      net: round(totalMonthRevenue - moderatorPay - designerPay - totalLeadCost - additionalCosts),
      netUsingActualAds: adSpendSaved == null ? null : round(totalMonthRevenue - moderatorPay - designerPay - adSpendSaved - additionalCosts),
      salariesFinalized: salaryData?.finalized === true,
    },
    payVisible: true,
  };
}

/** نسخة للمشاهد غير الأدمن: المرتبات والصافي بتتشال (نفس صلاحيات صفحة المحاسبة). */
export function stripPay(r: CockpitResponse): CockpitResponse {
  return {
    ...r,
    payVisible: false,
    // الترتيب بالصافي كان بيوصل لغير الأدمن وهو نفسه معلومة عن المرتب — بنرتّب بالإيراد بعد الرسايل.
    moderators: r.moderators
      // نوع المرتب و«متعطّل ولسه بيقبض» معلومات مرتب برضه — بتتشال.
      .map((m) => ({ ...m, pay: null, salaryType: '', paidWhileInactive: false, economics: { ...m.economics, miscShare: null, net: null } }))
      .sort((a, b) => (b.tasks.revenue - b.economics.leadCost) - (a.tasks.revenue - a.economics.leadCost)),
    // مصاريف المحاسبة (إعلان فعلي/نثرية) أدمن-فقط زي صفحة المحاسبة نفسها.
    company: { ...r.company, moderatorPay: null, designerPay: null, net: null, netUsingActualAds: null, adSpendSaved: null, miscExpenses: 0 },
  };
}
