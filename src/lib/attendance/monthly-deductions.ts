// تجميع شهر كامل لموظف واحد: يقرا مستندات الحضور، يحوّلها لمدخلات المحرّك النقي،
// ويطلع الأيام المخصومة + الفلوس + بنود payroll_entries المطلوبة.
//
// المصدر الوحيد اللي بتقرا منه تلات جهات: كرون الخصم الشهري، صفحة الحضور عند المدير،
// وصفحة «المرتب» عند الموظف. الحسبة النقية نفسها في `deductions.ts` — الملف ده مسؤول
// عن القراءة من Firestore وربط الإعدادات ببعضها بس.
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { resolvedSchedule, type ShiftOverrides } from '../shift-overrides';
import { loadShiftOverrides } from '../shift-override-store';
import { getShiftConfig } from '@/lib/shift-service';
import { SHIFT_TARGET_HOURS } from '@/lib/shift-types';
import type { ShiftConfig } from '@/lib/shift-types';
import { getAttendanceSettings } from './settings-service';
import type { AttendanceSettings } from './settings-types';
import { ATTENDANCE_COLLECTION, isExpectedOnDay, type EmployeeAttendanceStatus } from './employee-checkin';
import { readSlaCount } from './sla';
import {
  computeMonthDeductions, dayValue, daysInMonthKey,
  type AttendanceDayInput, type MonthDeductionResult,
} from './deductions';
import {
  resolveEmployeeConfig, resolveSalaryTypeForMonth,
  type EmployeeConfigInput, type ResolvedSalaryType,
} from './employee-config';
import { tallyRatings, settleRatings, ratingEntryReason } from '../conversation-rating';
import { isLivePayrollEntry, voidPayrollEntryFields } from '../payroll';

/** حالات اليوم المحسومة — غيرها (pending / late_extended / مفيش) لسه مستني النهارده. */
const FINAL_STATUSES: ReadonlySet<string> = new Set(['present_offline', 'present_online', 'absent', 'leave_planned', 'emergency']);

/** الأدوار اللي النبضة + مجموعة الأنشطة بتقيس وجودهم — مطابقة لـ TRACKED_ROLES في مسار النبضة. */
const HOURS_TRACKED_ROLES: ReadonlySet<string> = new Set(['moderator', 'team_leader', 'moderator_manager']);

/** معرّفات ثابتة لبنود الخصم — نفس المعرّف = تحديث مش تكرار (idempotent). */
export const attendanceEntryId = (monthKey: string, uid: string) => `att_days_${monthKey}_${uid}`;
export const slaEntryId = (monthKey: string, uid: string) => `att_sla_${monthKey}_${uid}`;
/** بند تقييم المحادثات — **ممكن يبقى موجب** (مكافأة)، بعكس باقي البنود هنا. */
export const ratingEntryId = (monthKey: string, uid: string) => `rating_${monthKey}_${uid}`;
/** بند النظام القديم (نصاب أيام البيت) — بيتشال لأصحاب النظام الجديد. */
export const legacyQuotaEntryId = (monthKey: string, uid: string) => `attendance_${monthKey}_${uid}`;

export interface EmployeeMonthSummary {
  uid: string;
  name: string;
  role: string;
  monthKey: string;
  salaryType: ResolvedSalaryType;
  fixedSalary: number;
  /** قيمة اليوم بالجنيه (0 لو مفيش مرتب ثابت). */
  dayValue: number;
  tracked: boolean;
  deductionsEnabled: boolean;
  /**
   * هل الخصم بالفلوس شغّال فعلاً؟ = خصم الموظف مفعّل **و** القفل الرئيسي مفتوح.
   * أي شاشة بتعرض «− كذا جنيه» لازم تسأل الحقل ده الأول: الأيام بتتحسب دايمًا
   * (عشان المراقبة)، بس تحويلها لفلوس مشروط.
   */
  moneyOn: boolean;
  /**
   * عدد الأيام اللي النظام اعتبر إن الموظف متوقّع فيها شغل.
   *
   * صفر = النظام **مش شغّال عليه أصلاً**: مودريتور من غير جدول شيفتات بيتعامل كأنه
   * إجازة كل يوم (عن قصد — مننبّهش على حد جدوله مش متسجّل)، فالنتيجة صفر غياب وصفر
   * خصم من غير أي علامة. لازم تبان للمدير، وإلا الصف بيبان «نضيف» وهو في الحقيقة فاضي.
   */
  expectedDays: number;
  /** هدف ساعات الشاشة بيتقاس لدوره ولا لأ. */
  hoursMeasurable: boolean;
  dayInputs: AttendanceDayInput[];
  deductions: MonthDeductionResult;
  slaViolations: number;
  /** عدد وحدات الخصم = floor(المخالفات ÷ العدد المطلوب لكل خصم). */
  slaPenaltyUnits: number;
  amounts: {
    attendance: number; // خصم أيام الحضور بالجنيه
    sla: number;        // خصم مخالفات الرد بالجنيه
    total: number;
  };
}

function tsToMs(v: unknown): number {
  const t = v as { toMillis?: () => number; seconds?: number; _seconds?: number } | null;
  if (!t) return 0;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (typeof t.seconds === 'number') return t.seconds * 1000;
  if (typeof t._seconds === 'number') return t._seconds * 1000;
  return 0;
}

/**
 * يقرا مستندات الشهر لموظف واحد ويرجّع الملخّص الكامل.
 *
 * القراءة بـ`getAll` على معرّفات محسوبة (مش استعلام) عن قصد: المستندات معرّفها
 * `{ymd}_{uid}` فمفيش داعي لفهرس، والتكلفة ثابتة = عدد أيام الشهر.
 */
export async function computeEmployeeMonthSummary(params: {
  user: EmployeeConfigInput & { name?: string };
  monthKey: string;
  settings?: AttendanceSettings;
  shiftConfig?: ShiftConfig;
  /**
   * مستندات الشهر لو المُنادي قراها أصلاً (زي /api/my-earnings). بتوفّر قراءة تانية
   * لنفس الـ31 مستند — مهم على مسار بيتفتح من الموظف نفسه.
   */
  preloadedDays?: Array<Record<string, unknown>>;
}): Promise<EmployeeMonthSummary> {
  const db = getAdminDb();
  const { user, monthKey } = params;
  const settings = params.settings ?? (await getAttendanceSettings());
  const shiftConfig = params.shiftConfig ?? (await getShiftConfig());

  const cfg = resolveEmployeeConfig(user, settings, monthKey);
  const { salaryType, fixedSalary } = resolveSalaryTypeForMonth(user, monthKey);

  const totalDays = daysInMonthKey(monthKey);
  const ymds = Array.from({ length: totalDays }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, '0')}`);

  const byYmd = new Map<string, Record<string, unknown>>();
  if (params.preloadedDays) {
    for (const d of params.preloadedDays) {
      if (typeof d?.ymd === 'string') byYmd.set(d.ymd, d);
    }
  } else {
    const refs = ymds.map((ymd) => db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${user.uid}`));
    const snaps = await db.getAll(...refs);
    snaps.forEach((s) => {
      if (!s.exists) return;
      const d = s.data() as Record<string, unknown>;
      if (typeof d.ymd === 'string') byYmd.set(d.ymd, d);
    });
  }

  const shiftSchedule = (user as { shiftSchedule?: Parameters<typeof isExpectedOnDay>[1] }).shiftSchedule;

  // خصم «نقص الساعات» بيتطبّق بس على الأدوار اللي وجودها **بيتقاس فعلاً**: النبضة
  // (`/api/moderator/heartbeat`) بتتبع المودريتور وقادة الفريق بس، ومجموعة الأنشطة
  // كلها محادثات. مصمم متحطّله ساعات هدف كان هيطلع بصفر دقيقة كل يوم ويتخصم يوم
  // كامل يوميًا على حاجة النظام أصلًا مش بيقيسها.
  const hoursMeasurable = HOURS_TRACKED_ROLES.has(user.role);
  const effectiveTargetHours = hoursMeasurable ? cfg.onScreenTargetHours : 0;

  const overrides: ShiftOverrides = new Map((await Promise.all(ymds.map(loadShiftOverrides))).flatMap(m => [...m]));
  const days: AttendanceDayInput[] = ymds.map((ymd) => {
    const d = byYmd.get(ymd);
    const { expected, startHour, endHour } = isExpectedOnDay(user.role, resolvedSchedule(shiftSchedule, user.uid, ymd, overrides), ymd, shiftConfig, settings, cfg.weeklyOffDays);

    // قبل تاريخ بدء النظام على الموظف ده = مش يوم شغل بالنسبة للخصم (بس بيفضل معروض).
    const beforeStart = !!cfg.startYmd && ymd < cfg.startYmd;
    // بكرة وما بعده — الشهر الجاري لسه بيجري، ومينفعش يوم لسه ماجاش يتحسب غياب.
    // والنهارده من غير حالة نهائية برضه لسه مااتحسمش: الغياب بيكتبه كرون الحضور عند قفل
    // التسجيل. من غير الشرط ده كل الناس كانت بتبان «غياب» من 12 بالليل لحد ما يسجّلوا.
    const today = todayYmdCairo();
    const undecidedToday = ymd === today && !FINAL_STATUSES.has(String(d?.status));
    const inFuture = ymd > today || undecidedToday;

    // «قاعدة أون سكرين» بتتحسب بالأكرم من الاتنين: دقايق التاب المفتوح (من النبضة)
    // أو دقايق الشغل الحقيقي المسجّلة. الشغل بيثبّت الوجود (قرار المالك) — يعني
    // موظفة كانت بترد فعلاً وقت ما النبضة وقعت مش المفروض تخسر الوقت ده.
    // `activityMinutes` هو اللي كرون attendance-auto-checkout بيختمه فعلًا؛ الاسم القديم
    // `activeMinutes` ما كانش بيتكتب في أي مكان، فقاعدة «الشغل بيثبّت الوجود» كانت ميتة.
    const onScreen = Math.max(
      Number(d?.onScreenMinutes) || 0,
      Number(d?.activityMinutes) || 0,
    );

    return {
      ymd,
      status: d?.status as EmployeeAttendanceStatus | undefined,
      lateMinutes: Number(d?.lateMinutes) || 0,
      earlyLeaveMinutes: Number(d?.earlyLeaveMinutes) || 0,
      onScreenMinutes: onScreen,
      targetHours: hoursMeasurable && overrides.has(ymd + '__' + user.uid) && user.attendanceProfile?.onScreenTargetHours == null
        ? SHIFT_TARGET_HOURS[overrides.get(ymd + '__' + user.uid)! ?? 'night']
        : effectiveTargetHours,
      excused: d?.excused === true,
      off: !expected || beforeStart || inFuture,
      autoCheckout: d?.autoCheckout === true,
      shiftMinutes: expected && startHour != null && endHour != null ? (endHour - startHour) * 60 : 0,
    };
  });

  const deductions = computeMonthDeductions({ days, settings });

  // مخالفات الرد المسجّلة للشهر ده — مستند عدّاد واحد (بدون فهرس مركّب).
  let slaViolations = 0;
  try {
    slaViolations = (await readSlaCount(monthKey, user.uid)).count;
  } catch {
    // المجموعة ممكن تكون لسه فاضية — مخالفات صفر أأمن من رمي الشهر كله.
  }

  const perUnit = Math.max(1, settings.slaViolationsPerPenalty);
  const slaPenaltyUnits = settings.slaEnabled ? Math.floor(slaViolations / perUnit) : 0;

  const dv = salaryType === 'fixed_plus_commission' || salaryType === 'fixed'
    ? dayValue(fixedSalary, monthKey, cfg.weeklyOffDays)
    : 0;

  // الخصم بالفلوس بيتصفّر لو الخصومات مش مفعّلة للموظف ده (موظف بالنسبة مثلاً:
  // مفيش «قيمة يوم» أصلاً نخصم منها) — التسجيل والتنبيهات بيفضلوا شغالين.
  //
  // القفل الرئيسي `systemEnabled` بيقفل **الاتنين**. النسخة الأولى كانت بتخلّي فرع
  // مخالفات الرد يعدّي من غيره، يعني المالك يقفل النظام من الإعدادات ويلاقي خصومات
  // لسه بتتكتب — والقفل اللي بيكدب أسوأ من إنه مايكونش موجود.
  const moneyOn = cfg.deductionsEnabled && settings.systemEnabled;
  const attendanceAmount = moneyOn && dv > 0 ? round2(deductions.totals.totalDays * dv) : 0;
  // خصم المخالفات مبلغ ثابت، فمش محتاج «قيمة يوم» — بيشتغل حتى لموظف بالنسبة لو
  // المدير فعّل الخصم عنده صراحة.
  const slaAmount = moneyOn && settings.slaEnabled && settings.slaPenaltyAmount > 0
    ? round2(slaPenaltyUnits * settings.slaPenaltyAmount)
    : 0;

  return {
    uid: user.uid,
    name: user.name || 'بدون اسم',
    role: user.role,
    monthKey,
    salaryType,
    fixedSalary,
    dayValue: round2(dv),
    tracked: cfg.tracked,
    deductionsEnabled: cfg.deductionsEnabled,
    moneyOn,
    expectedDays: days.filter((d) => !d.off).length,
    hoursMeasurable,
    dayInputs: days,
    deductions,
    slaViolations,
    slaPenaltyUnits,
    amounts: { attendance: attendanceAmount, sla: slaAmount, total: round2(attendanceAmount + slaAmount) },
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const cairoYmdFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
function todayYmdCairo(): string {
  return cairoYmdFormatter.format(new Date());
}

/**
 * نص سبب البند اللي بيظهر في المحاسبة وفي صفحة المرتب.
 *
 * ⚠️ إجماليات الشرائح (تأخير/انصراف/ساعات) محسوبة **قبل** السقف اليومي، والإجمالي
 * محسوب **بعده** — فمجموع البنود ممكن يبقى أكبر من الإجمالي. النص بيقول ده صراحة
 * بدل ما يسيب الموظف يجمع الأرقام ويلاقيها مش مظبوطة ويفتكر إن فيه غلط.
 */
export function attendanceEntryReason(s: EmployeeMonthSummary): string {
  const t = s.deductions.totals;
  const parts: string[] = [];
  if (t.absentCount > 0) parts.push(`غياب ${t.absentCount} يوم (${t.absentDays} يوم خصم)`);
  if (t.lateDays > 0) parts.push(`تأخير ${t.lateDays} يوم`);
  if (t.earlyLeaveDays > 0) parts.push(`انصراف بدري ${t.earlyLeaveDays} يوم`);
  if (t.hoursShortfallDays > 0) parts.push(`نقص ساعات ${t.hoursShortfallDays} يوم`);
  const detail = parts.length > 0 ? parts.join('، ') : 'بدون بنود';
  const rawSum = round2(t.lateDays + t.earlyLeaveDays + t.hoursShortfallDays + t.absentDays);
  const capped = rawSum > t.totalDays ? ' (بعد تطبيق السقف اليومي)' : '';
  return `خصم حضور: ${detail} — إجمالي ${t.totalDays} يوم${capped} × ${s.dayValue} ج`;
}

export function slaEntryReason(s: EmployeeMonthSummary, settings: AttendanceSettings): string {
  return `خصم تأخير الرد: ${s.slaViolations} مخالفة (كل ${settings.slaViolationsPerPenalty} مخالفة = ${settings.slaPenaltyAmount} ج)`;
}

/**
 * كتابة/تحديث/إلغاء بنود الخصم لموظف في شهر. بيحترم الإعفاء اليدوي (waived) زي كرون
 * النصاب القديم بالظبط. لو الخصم بقى صفر البند **بيتلغي** (مبلغ صفر + السبب والمبلغ القديم)
 * بدل ما يتمسح — قاعدة المالك (أكتوبر 2026): مفيش مسح لبيانات مالية.
 */
export async function upsertDeductionEntries(
  s: EmployeeMonthSummary,
  settings: AttendanceSettings,
): Promise<{ attendance: 'set' | 'cleared' | 'waived' | 'noop'; sla: 'set' | 'cleared' | 'waived' | 'noop' }> {
  const db = getAdminDb();

  async function apply(id: string, amount: number, reason: string) {
    const ref = db.collection('payroll_entries').doc(id);
    const existing = await ref.get();
    if (existing.exists && existing.data()?.waived === true) return 'waived' as const;
    if (amount > 0) {
      await ref.set(
        {
          userId: s.uid,
          monthKey: s.monthKey,
          type: 'penalty',
          amount,
          reason,
          source: 'attendance_auto',
          createdAt: (existing.exists ? existing.data()?.createdAt : null) ?? Timestamp.now(),
          updatedAt: Timestamp.now(),
          createdBy: 'system',
          createdByName: 'نظام الحضور',
          // بند كان اتلغى ورجع له مبلغ → بيرجع يتحسب. حقول الإلغاء القديمة بتفضل كتاريخ لآخر إلغاء،
          // وrevivedAt بيوضح إن البند رجع بعده.
          voided: false,
          ...(existing.exists && existing.data()?.voided === true ? { revivedAt: Timestamp.now() } : {}),
        },
        { merge: true },
      );
      return 'set' as const;
    }
    if (existing.exists && isLivePayrollEntry(existing.data())) {
      await ref.set(
        { ...voidPayrollEntryFields(existing.data(), 'recalculated_to_zero', 'system'), voidedAt: Timestamp.now(), updatedAt: Timestamp.now() },
        { merge: true },
      );
      return 'cleared' as const;
    }
    return 'noop' as const;
  }

  const attendance = await apply(attendanceEntryId(s.monthKey, s.uid), s.amounts.attendance, attendanceEntryReason(s));
  const sla = await apply(slaEntryId(s.monthKey, s.uid), s.amounts.sla, slaEntryReason(s, settings));

  // النظام الجديد بيلغي خصم نصاب أيام البيت (قرار المالك) — لو فيه بند قديم متعلّق
  // بالموظف ده نشيله، وإلا كان هيتخصم مرتين على نفس السلوك.
  if (s.salaryType === 'fixed_plus_commission') {
    const legacy = db.collection('payroll_entries').doc(legacyQuotaEntryId(s.monthKey, s.uid));
    const snap = await legacy.get();
    if (snap.exists && snap.data()?.waived !== true && isLivePayrollEntry(snap.data())) {
      await legacy.set(
        { ...voidPayrollEntryFields(snap.data(), 'legacy_quota_replaced_by_new_model', 'system'), voidedAt: Timestamp.now(), updatedAt: Timestamp.now() },
        { merge: true },
      );
    }
  }

  return { attendance, sla };
}

/** كل الموظفين اللي النظام بيتتبعهم (قراءة طازة — بيستخدمها الكرون). */
export async function loadTrackedEmployees(settings: AttendanceSettings): Promise<Array<EmployeeConfigInput & { name: string }>> {
  const snap = await getAdminDb().collection('users').where('isActive', '==', true).get();
  // `shiftSchedule` بقى جزء من EmployeeConfigInput نفسه (بيحدد هدف الساعات)،
  // فالتعريف الزائد بـunknown اللي كان هنا بقى بيتعارض معاه.
  const out: Array<EmployeeConfigInput & { name: string }> = [];
  snap.forEach((d) => {
    const u = d.data() as Record<string, unknown>;
    const user = {
      ...(u as unknown as EmployeeConfigInput),
      uid: (u.uid as string) || d.id,
      role: String(u.role || ''),
      name: (u.name as string) || 'بدون اسم',
      shiftSchedule: u.shiftSchedule as EmployeeConfigInput['shiftSchedule'],
    };
    if (resolveEmployeeConfig(user, settings).tracked) out.push(user);
  });
  return out;
}

export { tsToMs };

// ── تقييم المحادثات → فلوس ────────────────────────────────────────────────────

/**
 * تجميع تقييمات مودريتور في شهر، وتحويلها لبند مرتب.
 *
 * البند ده **ممكن يبقى موجب** — بعكس كل بنود الملف ده اللي كلها خصومات. عشان
 * كده بيتكتب بنوع `bonus` أو `penalty` حسب الإشارة، مش دايمًا `penalty`.
 *
 * المصدر `conversation_quality` (اللي كرون التقييم بيكتب فيه) مش المحادثات
 * نفسها: المحادثة بتحمل آخر درجة بس، والمودريتور ممكن يكون اتغيّر عليها بتحويل
 * — فالتقييم لازم ينسب للّي كان ماسكها وقت التقييم.
 */
export async function computeMonthRatings(monthKey: string, uid: string) {
  const db = getAdminDb();
  const [y, m] = monthKey.split('-').map(Number);
  const from = Timestamp.fromMillis(Date.UTC(y, m - 1, 1));
  const to = Timestamp.fromMillis(Date.UTC(y, m, 1));

  const snap = await db.collection('conversation_quality')
    .where('moderatorId', '==', uid)
    .where('createdAt', '>=', from)
    .where('createdAt', '<', to)
    .get();

  const rows: Array<{ aiScore?: number | null; clientRating?: number | null }> = [];
  for (const d of snap.docs) {
    const q = d.data();
    rows.push({
      aiScore: (q.scores as { score?: number } | undefined)?.score ?? null,
      // تقييم العميل بيتكتب على مستند التقييم لما يوصل (بيغلب درجة الـAI).
      clientRating: typeof q.clientRating === 'number' ? q.clientRating : null,
    });
  }

  const totals = tallyRatings(rows);
  const settlement = settleRatings(totals);
  return { totals, settlement };
}

/**
 * كتابة/تحديث/حذف بند التقييم لموظف في شهر. بيحترم الإعفاء اليدوي زي باقي البنود.
 */
export async function upsertRatingEntry(
  monthKey: string,
  uid: string,
): Promise<{ action: 'set' | 'cleared' | 'waived' | 'noop'; amount: number }> {
  const db = getAdminDb();
  const { totals, settlement } = await computeMonthRatings(monthKey, uid);
  const ref = db.collection('payroll_entries').doc(ratingEntryId(monthKey, uid));
  const existing = await ref.get();
  if (existing.exists && existing.data()?.waived === true) {
    return { action: 'waived', amount: 0 };
  }

  if (settlement.netUnits === 0) {
    if (existing.exists && isLivePayrollEntry(existing.data())) {
      await ref.set(
        { ...voidPayrollEntryFields(existing.data(), 'recalculated_to_zero', 'system'), voidedAt: Timestamp.now(), updatedAt: Timestamp.now() },
        { merge: true },
      );
      return { action: 'cleared', amount: 0 };
    }
    return { action: 'noop', amount: 0 };
  }

  // `amount` في payroll_entries دايمًا **موجب**، والاتجاه بيتحدد بالـtype
  // (`computeEntriesNet` بتجمع الـbonus وتطرح الباقي). كتابة مبلغ سالب هنا كانت
  // هتتقرا كخصم مضاعف.
  await ref.set({
    userId: uid,
    monthKey,
    type: settlement.netUnits > 0 ? 'bonus' : 'penalty',
    amount: Math.abs(settlement.amount),
    reason: ratingEntryReason(totals, settlement),
    source: 'rating_auto',
    createdAt: (existing.exists ? existing.data()?.createdAt : null) ?? Timestamp.now(),
    updatedAt: Timestamp.now(),
    createdBy: 'system',
    createdByName: 'نظام تقييم المحادثات',
    voided: false,
  }, { merge: true });

  return { action: 'set', amount: settlement.amount };
}
