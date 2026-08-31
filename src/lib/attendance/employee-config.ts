// حلّ إعدادات الحضور والراتب **لموظف واحد في شهر واحد**.
//
// نقي (بياخد شكل بنيوي مش نوع User) عشان يشتغل على السيرفر وفي المتصفح وفي الكرون
// من غير ما يجرّ معاه Firestore. كل مكان بيسأل «هي مطلوب منها حضور؟ / خصمها شغال؟ /
// نوع راتبها الشهر ده إيه؟» لازم يعدّي من هنا — الإجابات دي كانت متناثرة في 4 أماكن
// وكل واحد بيحسب الافتراضي بطريقة مختلفة شوية.
import { SHIFT_TARGET_HOURS, type DayOfWeek, type ShiftName, type WeekSchedule } from '../shift-types';
import type { AttendanceSettings } from './settings-types';

/**
 * الشيفت الغالب على موظف من جدوله الأسبوعي — الشيفت اللي بيشتغله في أكتر أيام.
 *
 * بيستخدم لتحديد هدف الساعات (صباحي 8 / مسائي 7). التعادل بيروح للصباحي عن قصد:
 * هو الأطول، والغلط في اتجاه «مطالب بساعة زيادة» بيتصلّح بشكوى، والغلط في
 * الاتجاه التاني بيعدّي من غير ما حد ياخد باله.
 */
export function dominantShift(schedule?: WeekSchedule | null): ShiftName | null {
  if (!schedule) return null;
  const counts: Record<ShiftName, number> = { morning: 0, evening: 0, night: 0 };
  for (const day of Object.values(schedule)) {
    if (!day) continue;
    for (const name of ['morning', 'evening', 'night'] as ShiftName[]) {
      if (day[name] === true) counts[name]++;
    }
  }
  const best = (['morning', 'evening', 'night'] as ShiftName[])
    .reduce((a, b) => (counts[b] > counts[a] ? b : a), 'morning');
  return counts[best] > 0 ? best : null;
}

export type ResolvedSalaryType = 'percentage' | 'fixed' | 'fixed_plus_commission';

/** الحد الأدنى من حقول المستخدم المطلوبة هنا. */
export interface EmployeeConfigInput {
  uid: string;
  role: string;
  isActive?: boolean;
  /** جدول الشيفتات الأسبوعي — بيحدد هدف الساعات لو المدير ما حطّش رقم صريح. */
  shiftSchedule?: WeekSchedule | null;
  salaryType?: string | null;
  fixedSalary?: number | null;
  salaryTypeEffectiveFrom?: string | null;
  prevSalaryType?: string | null;
  prevFixedSalary?: number | null;
  attendanceProfile?: {
    mode?: string;
    track?: boolean;
    policy?: string;
    requireLocation?: boolean;
    allowedLocationIds?: string[];
    onScreenTargetHours?: number;
    weeklyOffDays?: DayOfWeek[];
    startYmd?: string;
    deductionsEnabled?: boolean;
  } | null;
}

export interface ResolvedEmployeeConfig {
  uid: string;
  /** بيتسجّل له حضور أصلاً؟ */
  tracked: boolean;
  /** الحضور من المكتب لازم يتأكد بالـGPS؟ */
  requireLocation: boolean;
  /**
   * الأماكن اللي الموظف ده مسموح يسجّل منها (بالـid). فاضية = أي مكان مسجّل.
   *
   * الشيفت المسائي بيتسجّل من البيت، وبيت كل مودريتور مكان مختلف — فمن غير
   * التقييد ده كان أي حد يقدر يعدّي من بيت أي زميل، لأن `verifyLocation` بتقبل
   * **أقرب** مكان من القايمة كلها.
   */
  allowedLocationIds: string[];
  /** هدف ساعات الشاشة اليومي (0 = مش مفعّل). */
  onScreenTargetHours: number;
  /** إجازته الأسبوعية (بتاعته لو متحدّدة، وإلا العامة). */
  weeklyOffDays: DayOfWeek[];
  /** أول يوم النظام بيشتغل عليه (فاضي = من أول يوم). */
  startYmd: string | null;
  /** الخصومات المالية شغالة عليه؟ */
  deductionsEnabled: boolean;
  expectedMode: 'office' | 'remote';
}

/**
 * نوع راتب الموظف **في شهر معيّن**.
 *
 * التغيير في نص الشهر ممنوع (قرار المالك): لما المدير يغيّر النوع بيتسجّل الشهر
 * اللي يبدأ منه في `salaryTypeEffectiveFrom` والنوع القديم في `prevSalaryType`،
 * فالشهر الجاري بيفضل يتحسب بالقديم لحد ما يخلص. من غير ده، تغيير في يوم 20
 * كان هيعيد حساب الشهر كله بأثر رجعي.
 */
export function resolveSalaryTypeForMonth(
  u: EmployeeConfigInput,
  monthKey: string,
): { salaryType: ResolvedSalaryType; fixedSalary: number } {
  const current = normalizeSalaryType(u.salaryType);
  const effectiveFrom = typeof u.salaryTypeEffectiveFrom === 'string' ? u.salaryTypeEffectiveFrom : null;

  if (effectiveFrom && monthKey < effectiveFrom) {
    return {
      salaryType: normalizeSalaryType(u.prevSalaryType),
      fixedSalary: Math.max(0, Number(u.prevFixedSalary) || 0),
    };
  }
  return { salaryType: current, fixedSalary: Math.max(0, Number(u.fixedSalary) || 0) };
}

function normalizeSalaryType(v: unknown): ResolvedSalaryType {
  return v === 'fixed' || v === 'fixed_plus_commission' ? v : 'percentage';
}

/** إعدادات الحضور الفعلية لموظف = بروفايله فوق الإعدادات العامة. */
export function resolveEmployeeConfig(
  u: EmployeeConfigInput,
  settings: AttendanceSettings,
  monthKey?: string,
): ResolvedEmployeeConfig {
  const ap = u.attendanceProfile ?? null;
  const autoTrack = u.role === 'moderator' || u.role === 'designer';
  const tracked = ap?.track === false ? false : ap?.track === true ? true : autoTrack;

  // الخصم بيحتاج «قيمة يوم»، والقيمة دي مشتقة من المرتب الثابت. موظف بالنسبة بس
  // مالوش قيمة يوم معروفة، فالافتراضي عنده = تسجيل وتنبيهات من غير خصم (وضع دينا
  // في أغسطس 2026). المدير يقدر يفعّله صراحة لو حب.
  const salaryType = monthKey
    ? resolveSalaryTypeForMonth(u, monthKey).salaryType
    : normalizeSalaryType(u.salaryType);
  const deductionsEnabled = ap?.deductionsEnabled === true ? true
    : ap?.deductionsEnabled === false ? false
    : salaryType === 'fixed_plus_commission';

  const weeklyOffDays = Array.isArray(ap?.weeklyOffDays) && ap.weeklyOffDays.length > 0
    ? ap.weeklyOffDays
    : settings.weeklyOffDays;

  return {
    uid: u.uid,
    tracked,
    requireLocation: ap?.requireLocation === true,
    allowedLocationIds: Array.isArray(ap?.allowedLocationIds) ? ap.allowedLocationIds : [],
    // هدف الساعات: الرقم الصريح للموظف أولاً، وإلا اللي شيفته بيقول (8 صباحي /
    // 7 مسائي). الاشتقاق ده هو اللي بيخلّي إضافة موظف جديد ما تحتاجش خطوة
    // إعداد منفصلة يتنسى فيها الرقم فيطلع صفر — وصفر معناه «الخاصية مقفولة»،
    // يعني موظف بيعدّي الشهر كله من غير أي مساءلة عن ساعاته.
    onScreenTargetHours: resolveTargetHours(u, ap, monthKey),
    weeklyOffDays,
    startYmd: typeof ap?.startYmd === 'string' && ap.startYmd ? ap.startYmd : null,
    deductionsEnabled,
    expectedMode: ap?.mode === 'remote' ? 'remote' : 'office',
  };
}

/**
 * هدف ساعات الشاشة اليومي لموظف.
 *
 * الترتيب: رقم صريح في بروفايله → هدف شيفته الغالب → صفر (الخاصية مقفولة).
 * صفر صريح من المدير بيتحترم — هو الطريقة الوحيدة لقفل الخاصية عن موظف معيّن.
 */
function resolveTargetHours(
  u: EmployeeConfigInput,
  ap: EmployeeConfigInput['attendanceProfile'],
  monthKey?: string,
): number {
  // ⚠️ خاصية هدف الساعات كلها بتبدأ من سبتمبر 2026 — الفحص ده **قبل** أي حاجة
  // تانية عن قصد.
  //
  // قبل كده الافتراضي كان صفر (الخاصية مقفولة عمليًا). النسخة الأولى من الحارس
  // ده كانت بعد فحص الرقم الصريح، فرقم صريح كان بيسرّب بأثر رجعي: المدير يحط
  // 8 ساعات النهاردة، وفتح شهر يونيو في المحاسبة يولّد خصم «نقص ساعات» على
  // مرتب اتدفع خلاص — خصم اتخلق من إعداد جديد مش من سلوك الموظف.
  //
  // النقل ده آمن دلوقتي: قِست الإنتاج، **صفر موظف** عنده رقم صريح، فمفيش أي
  // شهر محسوب هيتغيّر. لو كان فيه، كان لازم ترحيل بدل تغيير القاعدة.
  if (monthKey && monthKey < SHIFT_TARGET_HOURS_FROM_MONTH) return 0;

  // `Number(...)` مش `typeof`: قيمة متخزّنة كنص ("0" من واجهة أو من MCP) كانت
  // بتفشل فحص النوع وتقع على الاشتقاق — يعني صفر صريح (الطريقة الوحيدة لقفل
  // الخاصية عن موظف) كان بيتحوّل لـ8 ساعات وخصم مالوش أساس.
  const explicitNum = Number(ap?.onScreenTargetHours);
  if (ap?.onScreenTargetHours !== null && ap?.onScreenTargetHours !== undefined
      && Number.isFinite(explicitNum)) {
    return Math.max(0, explicitNum);
  }

  const shift = dominantShift(u.shiftSchedule);
  return shift ? SHIFT_TARGET_HOURS[shift] : 0;
}

/** أول شهر بيتطبّق فيه اشتقاق هدف الساعات من الشيفت (قرار المالك، أغسطس 2026). */
export const SHIFT_TARGET_HOURS_FROM_MONTH = '2026-09';

/** هل النظام شغال على الموظف ده في اليوم ده؟ (قبل تاريخ البدء = لأ) */
export function isWithinStart(cfg: ResolvedEmployeeConfig, ymd: string): boolean {
  return !cfg.startYmd || ymd >= cfg.startYmd;
}

/** هل اليوم ده إجازة (أسبوعية أو رسمية) للموظف ده؟ */
export function isOffDay(
  ymd: string,
  weekday: DayOfWeek,
  cfg: ResolvedEmployeeConfig,
  settings: AttendanceSettings,
): boolean {
  if (cfg.weeklyOffDays.includes(weekday)) return true;
  return settings.holidays.includes(ymd);
}
