// محرّك خصومات الحضور — المصدر الوحيد لتحويل «سلوك الحضور» إلى فلوس.
//
// نقي بالكامل (بيستورد من `settings-types` و`tz` بس) عشان يشتغل بالحرف نفسه في:
//   - كرون الحساب الشهري اللي بيكتب في payroll_entries
//   - صفحة الحضور عند المدير
//   - صفحة «المرتب» عند الموظف
// أي اختلاف بين الأرقام التلاتة معناه إن حد كرّر المعادلة بره الملف ده.
//
// السياسة (قرار المالك، أغسطس 2026):
//   قيمة اليوم = الراتب الثابت ÷ (أيام الشهر − الإجازات الأسبوعية)
//   الأجازات الرسمية **مش** بتتشال من المقام: هي أيام مدفوعة، فلو شلناها كانت
//   قيمة اليوم هتكبر وخصم كل يوم تاني هيغلى — عقوبة مستخبية على شهر فيه أجازة.
//   وبنفس المنطق أيام الإجازة المعتمدة مش بتتشال كمان.
import { businessWeekday } from '../tz';
import type { DayOfWeek } from '../shift-types';
import {
  type AttendanceSettings,
  lateDeductionDays,
  earlyLeaveDeductionDays,
  absentDeductionDays,
  hoursShortfallDeductionDays,
  lateBankableMinutes,
} from './settings-types';
import type { EmployeeAttendanceStatus } from './employee-checkin';

// Cairo business date: strict attendance rules never change historical payroll.
export const ATTENDANCE_RULES_V4_FROM = '2026-10-09';
/**
 * أول يوم بيتخصم فيه «نسي الانصراف» (قرار المالك، 15 أكتوبر 2026). قبله زرار الانصراف كان
 * بيختفي الساعة 4 بسبب مواعيد الشيفت الغلط، فالقفل التلقائي ما كانش ذنب الموظف.
 */
export const AUTO_CHECKOUT_PENALTY_FROM = '2026-10-15';

/** يوم واحد كما هو مسجّل — الشكل ده مستقل عن Firestore عن قصد. */
export interface AttendanceDayInput {
  ymd: string;
  status?: EmployeeAttendanceStatus;
  /** دقايق التأخير عن ميعاد بداية الشيفت. */
  lateMinutes?: number;
  /** دقايق الانصراف قبل نهاية الشيفت. */
  earlyLeaveMinutes?: number;
  /** دقايق الوجود الفعلي على الشاشة (للشيفت المسائي). */
  onScreenMinutes?: number;
  /** هدف اليوم بالساعات. 0/غير موجود = خاصية الساعات مش مفعّلة للموظف ده. */
  targetHours?: number;
  /** المدير عذره — اليوم ده بلا أي خصم وبلا احتساب في تكرار الغياب. */
  excused?: boolean;
  /** مش مطلوب منه شغل (إجازة أسبوعية / أجازة رسمية / مش على شيفت). */
  off?: boolean;
  /** نسي يسجّل الانصراف واتقفل تلقائي — عليه خصم `autoCheckoutPenaltyMinutes`. */
  autoCheckout?: boolean;
  /** طول شيفت اليوم بالدقايق — عشان «ساعة» تتحوّل لجزء اليوم الصح (⅛ للصباحي، 1/7 للمسائي). */
  shiftMinutes?: number;
}

export interface DayDeduction {
  ymd: string;
  status: EmployeeAttendanceStatus | 'off';
  lateMinutes: number;
  earlyLeaveMinutes: number;
  /** خصم التأخير + الانصراف البدري + نقص الساعات، **بعد** تطبيق سقف اليوم. */
  partialDays: number;
  /** خصم الغياب (خارج السقف). */
  absentDays: number;
  totalDays: number;
  excused: boolean;
  autoCheckout: boolean;
  /** بنود الخصم بالعربي للعرض في صفحة المرتب وجدول المدير. */
  reasons: string[];
}

export interface MonthDeductionTotals {
  lateMinutes: number;
  lateDays: number;
  earlyLeaveMinutes: number;
  earlyLeaveDays: number;
  /** أيام «نسي الانصراف» وخصمها (قبل سقف اليوم). */
  autoCheckoutCount: number;
  autoCheckoutDays: number;
  hoursShortfallDays: number;
  absentCount: number;
  absentDays: number;
  excusedCount: number;
  /** دقايق التأخير الخفيف اللي اتغطّت من الرصيد الشهري (بدل ما تتخصم). */
  lateBankUsedMinutes: number;
  /** الباقي من الرصيد الشهري بالدقايق. */
  lateBankRemainingMinutes: number;
  /** إجمالي الأيام المخصومة (جزئي + غياب). */
  totalDays: number;
}

export interface MonthDeductionResult {
  days: DayDeduction[];
  totals: MonthDeductionTotals;
}

const PRESENT: ReadonlySet<string> = new Set(['present_offline', 'present_online']);
/** الإجازة المعتمدة فقط معفاة؛ الحالات المؤقتة والطوارئ تحتاج قرار الإدارة. */
const NO_DEDUCTION: ReadonlySet<string> = new Set(['leave_planned']);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** عدد الأيام في شهر 'YYYY-MM'. */
export function daysInMonthKey(monthKey: string): number {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** يوم الأسبوع (بتوقيت القاهرة) لتاريخ 'YYYY-MM-DD'. */
export function weekdayForYmd(ymd: string): DayOfWeek {
  const [y, m, d] = ymd.split('-').map(Number);
  // الظهر بتوقيت UTC دايماً جوّه نفس اليوم الميلادي في القاهرة — بيتفادى غلطة
  // التوقيت الصيفي اللي بتخلي بداية اليوم ترجع لليوم اللي قبله.
  return businessWeekday(Date.UTC(y, m - 1, d, 12));
}

/**
 * أيام الشهر المدفوعة = كل الأيام ناقص الإجازات الأسبوعية.
 * دي مقام قيمة اليوم — شوف ترويسة الملف لسبب استبعاد الأجازات الرسمية من الطرح.
 */
export function payableDaysInMonth(monthKey: string, weeklyOffDays: DayOfWeek[]): number {
  const off = new Set(weeklyOffDays);
  const total = daysInMonthKey(monthKey);
  let count = 0;
  for (let d = 1; d <= total; d++) {
    const ymd = `${monthKey}-${String(d).padStart(2, '0')}`;
    if (!off.has(weekdayForYmd(ymd))) count++;
  }
  return count;
}

/** قيمة اليوم بالجنيه لموظف براتب ثابت. */
export function dayValue(fixedSalary: number, monthKey: string, weeklyOffDays: DayOfWeek[]): number {
  const days = payableDaysInMonth(monthKey, weeklyOffDays);
  if (days <= 0) return 0;
  return Math.max(0, fixedSalary) / days;
}

/**
 * حساب خصومات شهر كامل لموظف واحد.
 *
 * أيام الغياب بتتحسب **بالترتيب الزمني** عشان قاعدة التكرار (أول غياب في الشهر
 * بسعر، واللي بعده بسعر أعلى) تطلع نفس النتيجة مهما كان ترتيب الإدخال.
 */
export function computeMonthDeductions(params: {
  days: AttendanceDayInput[];
  settings: AttendanceSettings;
}): MonthDeductionResult {
  const { settings: s } = params;
  const sorted = [...params.days].sort((a, b) => a.ymd.localeCompare(b.ymd));

  const out: DayDeduction[] = [];
  const totals: MonthDeductionTotals = {
    lateMinutes: 0, lateDays: 0,
    earlyLeaveMinutes: 0, earlyLeaveDays: 0,
    autoCheckoutCount: 0, autoCheckoutDays: 0,
    hoursShortfallDays: 0,
    absentCount: 0, absentDays: 0,
    excusedCount: 0,
    lateBankUsedMinutes: 0,
    lateBankRemainingMinutes: Math.max(0, s.lateBankMonthlyMinutes),
    totalDays: 0,
  };

  let priorAbsences = 0;
  // رصيد التأخير الشهري، بيتصرف **بالترتيب الزمني** — عشان اليوم اللي بيستهلك آخر
  // دقيقة في الرصيد يبقى هو نفسه في كل شاشة. لو الترتيب اتغيّر، نفس الشهر كان
  // هيطلع خصم مختلف عند المدير وعند الموظف.
  let lateBankLeft = Math.max(0, s.lateBankMonthlyMinutes);

  for (const day of sorted) {
    const strict = day.ymd >= ATTENDANCE_RULES_V4_FROM;
    const status = (day.off ? 'off' : day.status ?? (strict ? 'absent' : 'pending')) as EmployeeAttendanceStatus | 'off';
    const lateMinutes = Math.max(0, day.lateMinutes ?? 0);
    const earlyLeaveMinutes = Math.max(0, day.earlyLeaveMinutes ?? 0);
    const reasons: string[] = [];

    const base: DayDeduction = {
      ymd: day.ymd,
      status,
      lateMinutes,
      earlyLeaveMinutes,
      partialDays: 0,
      absentDays: 0,
      totalDays: 0,
      excused: !!day.excused,
      autoCheckout: !!day.autoCheckout,
      reasons,
    };

    // المدير عذر اليوم، أو مش يوم شغل → تسجيل بلا خصم.
    //
    // ⚠️ `systemEnabled` **مش** بيتفحص هنا عن قصد. الإعداد ده معناه «سجّل ونبّه من
    // غير خصم فلوس»، والقفل بيتطبّق على المبلغ في `monthly-deductions`. لما كان
    // بيقفل الحسبة نفسها، المدير اللي بيقفل النظام عشان يراقب كان بيلاقي إجمالي
    // التأخير صفر وكل الأيام نضيفة — يعني المراقبة اللي قفل النظام عشانها اختفت.
    if (day.excused || day.off || status === 'off') {
      if (day.excused) {
        totals.excusedCount++;
        reasons.push('معذور — بقرار الإدارة');
      }
      out.push(base);
      continue;
    }

    if (NO_DEDUCTION.has(status) || (!strict && status !== 'absent' && !PRESENT.has(status))) {
      out.push(base);
      continue;
    }

    if (!PRESENT.has(status)) {
      const days = absentDeductionDays(priorAbsences, s);
      priorAbsences++;
      totals.absentCount++;
      totals.absentDays += days;
      base.absentDays = days;
      base.totalDays = days;
      reasons.push(priorAbsences === 1 ? `غياب (${days} يوم)` : `غياب متكرر (${days} يوم)`);
      out.push(base);
      continue;
    }

    // ── يوم حضور: تأخير + انصراف بدري + نقص ساعات، والمجموع محكوم بسقف اليوم ──
    let partial = 0;

    // بنك التأخير الشهري: تأخير خفيف (بعد السماح ولحد نطاق البنك) بياكل من الرصيد
    // بدل ما يتخصم. الرصيد بيتصرف كامل-أو-لا-شيء لليوم الواحد: لو الباقي أقل من
    // اللي اليوم محتاجه، اليوم بيتخصم بالسلّم والرصيد ما بيتلمسش. الترتيب ده مقصود —
    // لو كنا خصمنا «جزء» من الرصيد وسبنا اليوم يتخصم كمان، كان الموظف هيدفع مرتين
    // على نفس التأخير: مرة من رصيده ومرة من مرتبه.
    const bankable = lateBankableMinutes(lateMinutes, s);
    const coveredByBank = bankable > 0 && bankable <= lateBankLeft;
    if (coveredByBank) {
      lateBankLeft -= bankable;
      totals.lateBankUsedMinutes += bankable;
      reasons.push(`تأخير ${lateMinutes} دقيقة — مغطّى من رصيد الشهر (باقي ${lateBankLeft} دقيقة)`);
    }

    // ⚠️ نطاق البنك (21–30) بيقع **تحت** أول شريحة في السلّم (31)، فلو الرصيد خلص
    // كان `lateDeductionDays` هيرجّع صفر والتأخير ده يبقى مجاني للأبد — والبنك يبقى
    // بلا معنى. بعد ما الرصيد يخلص، التأخير في النطاق ده بياخد **أول شريحة** في
    // السلّم (ربع يوم) زي ما اتفق، مش صفر.
    const postBankDays = bankable > 0 && s.lateTiers.length > 0 ? s.lateTiers[0].deductionDays : 0;
    const lateDays = coveredByBank ? 0 : Math.max(lateDeductionDays(lateMinutes, s), postBankDays);
    if (lateDays > 0) {
      partial += lateDays;
      totals.lateDays += lateDays;
      const bankNote = bankable > 0 ? ' — الرصيد الشهري خلص' : '';
      reasons.push(`تأخير ${lateMinutes} دقيقة (${formatDayFraction(lateDays)})${bankNote}`);
    }
    totals.lateMinutes += lateMinutes;

    const earlyDays = earlyLeaveDeductionDays(earlyLeaveMinutes, s);
    if (earlyDays > 0) {
      partial += earlyDays;
      totals.earlyLeaveDays += earlyDays;
      reasons.push(`انصراف بدري ${earlyLeaveMinutes} دقيقة (${formatDayFraction(earlyDays)})`);
    }
    totals.earlyLeaveMinutes += earlyLeaveMinutes;

    // نسي يسجّل الانصراف → اليوم اتقفل لوحده. خصم بالدقايق محوّل لجزء من شيفته هو.
    const forgotMinutes = Math.max(0, s.autoCheckoutPenaltyMinutes ?? 0);
    if (day.autoCheckout && day.ymd >= AUTO_CHECKOUT_PENALTY_FROM && forgotMinutes > 0) {
      const shiftMinutes = day.shiftMinutes && day.shiftMinutes > 0 ? day.shiftMinutes : 480;
      const forgotDays = Math.min(1, forgotMinutes / shiftMinutes);
      partial += forgotDays;
      totals.autoCheckoutCount++;
      totals.autoCheckoutDays += forgotDays;
      reasons.push(`نسي يسجّل الانصراف — خصم ${formatMinutes(forgotMinutes)} (${formatDayFraction(round2(forgotDays))})`);
    }

    const targetHours = Math.max(0, day.targetHours ?? 0);
    if (targetHours > 0) {
      const hoursDays = hoursShortfallDeductionDays(day.onScreenMinutes ?? 0, targetHours, s);
      if (hoursDays > 0) {
        partial += hoursDays;
        totals.hoursShortfallDays += hoursDays;
        const shortMin = Math.round(targetHours * 60 - Math.max(0, day.onScreenMinutes ?? 0));
        reasons.push(`نقص ساعات ${formatMinutes(shortMin)} (${formatDayFraction(hoursDays)})`);
      }
    }

    // سقف اليوم الواحد — الغياب مستثنى منه عن قصد (شوف settings-types).
    const capped = Math.min(partial, s.maxDailyDeductionDays);
    if (capped < partial) reasons.push(`السقف اليومي (${formatDayFraction(s.maxDailyDeductionDays)})`);

    base.partialDays = round2(capped);
    base.totalDays = round2(capped);
    out.push(base);
  }

  // إجماليات الشرائح فوق دي قبل السقف؛ المجموع الحقيقي هو مجموع الأيام بعد السقف.
  totals.lateBankRemainingMinutes = lateBankLeft;
  totals.totalDays = round2(out.reduce((sum, d) => sum + d.totalDays, 0));
  totals.lateDays = round2(totals.lateDays);
  totals.earlyLeaveDays = round2(totals.earlyLeaveDays);
  totals.autoCheckoutDays = round2(totals.autoCheckoutDays);
  totals.hoursShortfallDays = round2(totals.hoursShortfallDays);

  return { days: out, totals };
}

/** «ربع يوم» / «نص يوم» / «يوم» / «1.25 يوم» للعرض. */
export function formatDayFraction(days: number): string {
  if (days === 0.25) return 'ربع يوم';
  if (days === 0.5) return 'نص يوم';
  if (days === 0.75) return 'تلاتة أرباع اليوم';
  if (days === 1) return 'يوم كامل';
  if (days === 2) return 'يومين';
  return `${round2(days)} يوم`;
}

/** «ساعة و20 دقيقة» / «45 دقيقة». */
export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} دقيقة`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const hourPart = h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : `${h} ساعات`;
  return rest > 0 ? `${hourPart} و${rest} دقيقة` : hourPart;
}
