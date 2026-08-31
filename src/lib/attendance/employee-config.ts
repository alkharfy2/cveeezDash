// حلّ إعدادات الحضور والراتب **لموظف واحد في شهر واحد**.
//
// نقي (بياخد شكل بنيوي مش نوع User) عشان يشتغل على السيرفر وفي المتصفح وفي الكرون
// من غير ما يجرّ معاه Firestore. كل مكان بيسأل «هي مطلوب منها حضور؟ / خصمها شغال؟ /
// نوع راتبها الشهر ده إيه؟» لازم يعدّي من هنا — الإجابات دي كانت متناثرة في 4 أماكن
// وكل واحد بيحسب الافتراضي بطريقة مختلفة شوية.
import type { DayOfWeek } from '../shift-types';
import type { AttendanceSettings } from './settings-types';

export type ResolvedSalaryType = 'percentage' | 'fixed' | 'fixed_plus_commission';

/** الحد الأدنى من حقول المستخدم المطلوبة هنا. */
export interface EmployeeConfigInput {
  uid: string;
  role: string;
  isActive?: boolean;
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
    onScreenTargetHours: Math.max(0, Number(ap?.onScreenTargetHours) || 0),
    weeklyOffDays,
    startYmd: typeof ap?.startYmd === 'string' && ap.startYmd ? ap.startYmd : null,
    deductionsEnabled,
    expectedMode: ap?.mode === 'remote' ? 'remote' : 'office',
  };
}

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
