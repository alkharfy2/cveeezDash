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
import { pipelineStage } from '@/lib/whatsapp/pipeline-stage';
import {
  buildUserPayout, applyAdjustment, applyEntries, getMonthModel, countsAsRevenue,
  type MonthAggregates, type PayrollTask,
} from '@/lib/payroll';
import { resolveSalaryTypeForMonth, type EmployeeConfigInput } from '@/lib/attendance/employee-config';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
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

export type Channel = 'official' | 'gateway';

export interface SourceRow { name: string; channel: Channel; leads: number; converted: number; lost: number }

export interface ModeratorCockpitRow {
  uid: string;
  name: string;
  isActive: boolean;
  salaryType: string;
  leads: {
    total: number; converted: number; lost: number; pending: number;
    official: number; gateway: number;
    sources: SourceRow[];
  };
  messages: {
    replied: number;          // official + gateway
    repliedOfficial: number;
    repliedGateway: number | null; // null = فهرس gateway_messages(sentBy,timestamp) مش منشور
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
    onScreenHours: number;
  };
  pay: {
    fixed: number;
    commission: number;
    adjustments: number;      // تعديل يدوي + سلف/جزاءات/مكافآت (موجب أو سالب)
    final: number;            // اللي هيتصرف فعلًا
  };
  economics: {
    leadCost: number;         // leads.total × leadCostEgp
    lostLeadCost: number;     // leads.lost × leadCostEgp
    miscShare: number;
    net: number;              // revenue − pay.final − leadCost − miscShare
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
  /** محادثات بوابة اتعملت بحملة تسويقية ومحدش رد فيها — مستبعدة من الرسايل. */
  campaignBlasts: number;
  company: {
    revenue: number;              // كل مهام الشهر المدفوعة (مودريتورز + غيرهم)
    leads: number;
    leadCost: number;             // كل الرسايل × leadCostEgp
    adSpendSaved: number | null;  // الإعلان الفعلي المحفوظ في المحاسبة (شامل الضريبة) — للمقارنة
    miscExpenses: number;
    moderatorPay: number;
    designerPay: number;
    net: number;                  // revenue − moderatorPay − designerPay − leadCost − misc
    netUsingActualAds: number | null;
    salariesFinalized: boolean;
  };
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
  const statsEnd = Math.min(end, nowMs);

  const [settings, usersSnap, tasksSnap, offConvSnap, gwConvSnap, attSnap, salarySnap, entriesSnap, attendanceSettings, stats] = await Promise.all([
    loadCockpitSettings(db),
    db.collection('users').where('role', 'in', ['moderator', 'designer']).get(),
    db.collection('tasks').where('createdAt', '>=', startTs).where('createdAt', '<', endTs).get(),
    db.collection('whatsapp_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<', endTs).get(),
    db.collection('gateway_conversations').where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<', endTs).get()
      .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] })),
    db.collection('employee_attendance').where('ymd', '>=', `${monthKey}-01`).where('ymd', '<=', `${monthKey}-31`).get(),
    db.collection('salaries').doc(monthKey).get(),
    db.collection('payroll_entries').where('monthKey', '==', monthKey).get(),
    getAttendanceSettings(),
    aggregateModeratorRangeSmart(db, start, statsEnd),
  ]);

  // ── الناس ──
  const users = new Map<string, UserDoc>();
  usersSnap.forEach((d) => users.set(d.id, { uid: d.id, ...(d.data() as Omit<UserDoc, 'uid'>) }));
  const moderatorUids = [...users.values()].filter((u) => u.role === 'moderator').map((u) => u.uid);

  // ── المهام ──
  type TaskRow = PayrollTask & { id: string; paid: number; status: string; moderatorId: string; designerId: string; phone: string; conversationId: string; servicesCount: number };
  const tasks: TaskRow[] = tasksSnap.docs.map((d) => {
    const t = d.data() as Record<string, unknown>;
    const services = Array.isArray(t.services) ? (t.services as unknown[]) : [];
    return {
      id: d.id,
      paid: Number(t.financialPaid) || 0,
      financialPaid: Number(t.financialPaid) || 0,
      services,
      clientFeedback: (t.clientFeedback as { rating?: number }) || null,
      status: String(t.status || ''),
      moderatorId: String(t.moderatorId || t.createdBy || ''),
      designerId: String(t.designerId || ''),
      phone: digits(t.clientPhone),
      conversationId: String(t.conversationId || ''),
      servicesCount: services.length,
    };
  });
  const paidTasks = tasks.filter((t) => countsAsRevenue({ financialPaid: t.paid, status: t.status }));
  const paidPhones = new Set(paidTasks.map((t) => t.phone).filter(Boolean));
  const paidConvIds = new Set(paidTasks.map((t) => t.conversationId).filter(Boolean));

  // ── الرسايل (المحادثات الجديدة) ──
  const lostAfterMs = settings.lostAfterDays * 86_400_000;
  type Lead = { uid: string; channel: Channel; source: string; converted: boolean; lost: boolean };
  const leads: Lead[] = [];
  // رسايل حملات البوابة اللي محدش رد عليها: مستند محادثة اتعمل لأن إحنا بعتنا، مش لأن
  // عميل كتب — مش «رسالة جاية» ولا بتكلّف 15ج. على الإنتاج (سبتمبر 2026) كانت نص
  // المحادثات الجديدة (755 من 1510)، كلها رسالة واحدة خارجة من غير رد.
  let campaignBlasts = 0;
  const pushLead = (id: string, c: Record<string, unknown>, channel: Channel) => {
    if (channel === 'gateway') {
      const engaged = !!c.assignedModerator || !!c.ownerModerator || c.lastMessageDirection === 'inbound';
      if (!engaged || (Number(c.messageCount) || 0) <= 1) { campaignBlasts++; return; }
    }
    const owner = String(c.ownerModerator || '');
    const assigned = String(c.assignedModerator || '');
    const stage = pipelineStage(c as Parameters<typeof pipelineStage>[0], nowMs);
    const phone = channel === 'official' ? digits(id) : digits(c.clientPhone);
    const converted = stage === 'sold' || paidConvIds.has(id) || (!!phone && paidPhones.has(phone));
    const lost = !converted && nowMs - toMs(c.firstMessageAt) > lostAfterMs;
    const camp = c.campaign as { campaignName?: string; adName?: string } | undefined;
    const source = channel === 'official'
      ? (camp?.campaignName || camp?.adName || (c.source === 'ad' || c.entryPoint === 'ctwa' ? 'إعلان (غير محدد)' : String(c.source || 'مباشر')))
      : String(c.channelNumberDisplay || c.brandId || 'البوابة');
    leads.push({ uid: (converted && owner) ? owner : (assigned || owner), channel, source, converted, lost });
  };
  offConvSnap.forEach((d) => pushLead(d.id, d.data() as Record<string, unknown>, 'official'));
  for (const d of gwConvSnap.docs) pushLead(d.id, d.data() as Record<string, unknown>, 'gateway');

  // ── الحضور ──
  const PRESENT = new Set(['present_offline', 'present_online']);
  const att = new Map<string, { present: number; absent: number; onScreenMin: number; expected: number }>();
  attSnap.forEach((d) => {
    const a = d.data() as Record<string, unknown>;
    const uid = String(a.uid || d.id.split('_')[1] || '');
    if (!uid) return;
    const row = att.get(uid) ?? { present: 0, absent: 0, onScreenMin: 0, expected: 0 };
    const status = String(a.status || '');
    if (PRESENT.has(status)) { row.present++; row.expected++; }
    else if (status === 'absent') { row.absent++; row.expected++; }
    row.onScreenMin += Math.max(Number(a.onScreenMinutes) || 0, Number(a.activeMinutes) || 0);
    att.set(uid, row);
  });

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

  // ردود البوابة لكل مودريتور — count() بفهرس (sentBy, timestamp). لو الفهرس مش منشور
  // بنرجّع null بدل ما نوقّع الصفحة كلها.
  const gatewayReplies = new Map<string, number | null>();
  await Promise.all(moderatorUids.map(async (uid) => {
    try {
      const c = await db.collection('gateway_messages')
        .where('sentBy', '==', uid).where('timestamp', '>=', startTs).where('timestamp', '<', endTs).count().get();
      gatewayReplies.set(uid, c.data().count);
    } catch { gatewayReplies.set(uid, null); }
  }));

  let moderatorPay = 0;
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
    const a = att.get(uid) ?? { present: 0, absent: 0, onScreenMin: 0, expected: 0 };
    const payout = payoutFor(u, 'moderator');
    const fixed = payout.isFixedPlusCommission || payout.isFixedSalary ? (payout.fixedBase ?? resolveSalaryTypeForMonth({ ...u, role: 'moderator' }, monthKey).fixedSalary) : 0;
    const commission = payout.isFixedPlusCommission ? (payout.commission ?? 0) : (payout.isFixedSalary ? 0 : (payout.baseSalary ?? payout.salary));
    const final = payout.salary;
    moderatorPay += final;
    const converted = myLeads.filter((l) => l.converted).length;
    const lost = myLeads.filter((l) => l.lost).length;
    const leadCost = myLeads.length * settings.leadCostEgp;
    const gw = gatewayReplies.get(uid) ?? null;
    return {
      uid, name: u.name || u.email || uid, isActive: u.isActive !== false, salaryType: String(u.salaryType || 'percentage'),
      leads: {
        total: myLeads.length, converted, lost, pending: myLeads.length - converted - lost,
        official: myLeads.filter((l) => l.channel === 'official').length,
        gateway: myLeads.filter((l) => l.channel === 'gateway').length,
        sources: [...sources.values()].sort((x, z) => z.leads - x.leads),
      },
      messages: {
        replied: (st?.msgsReplied ?? 0) + (gw ?? 0),
        repliedOfficial: st?.msgsReplied ?? 0,
        repliedGateway: gw,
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
        expectedDays: a.expected, presentDays: a.present, absentDays: a.absent,
        onScreenHours: round(a.onScreenMin / 60),
      },
      pay: {
        fixed: round(fixed), commission: round(commission),
        adjustments: round(final - fixed - commission),
        final: round(final),
      },
      economics: {
        leadCost: round(leadCost),
        lostLeadCost: round(lost * settings.leadCostEgp),
        miscShare: round(miscShare),
        net: round(revenue - final - leadCost - miscShare),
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
      .filter((r) => r.isActive || r.leads.total || r.tasks.count || r.messages.replied || r.attendance.expectedDays || r.pay.final)
      .sort((a, b) => b.economics.net - a.economics.net),
    campaignBlasts,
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
  };
}
