// إعدادات نظام الحضور والانصراف والخصومات — أنواع + قيم افتراضية + دوال حسابية نقية.
//
// الملف ده PURE عن قصد (مفيش Admin SDK ولا استيراد سيرفر) عشان يشتغل بالحرف نفسه
// على السيرفر (الكرون + الـAPI) وعلى المتصفح (صفحة الإعدادات + صفحة المرتب) —
// نفس فلسفة `monthly.ts` و`shift-types.ts`. أي حسبة فلوس تتكتب هنا مرة واحدة بس.
//
// ⚠️ كل قيمة هنا **بتتظبط من لوحة التحكم** (قرار المالك، أغسطس 2026). الأرقام
// اللي تحت دي مجرد نقطة بداية معقولة لأول تشغيل — مش سياسة مثبّتة في الكود.
import type { DayOfWeek } from '../shift-types';

/** الأدوار اللي بتشوف وتعدّل إعدادات الحضور وجدول الحضور. */
export const ATTENDANCE_MANAGER_ROLES: ReadonlySet<string> = new Set([
  'admin', 'team_leader', 'moderator_manager', 'designer_manager',
]);

// ── الموقع ──────────────────────────────────────────────────────────────────
export interface OfficeLocation {
  id: string;
  label: string;
  lat: number;
  lng: number;
  /** نصف قطر السماح بالمتر — أي حضور جوّاه يتحسب «من المكتب». */
  radiusMeters: number;
}

// ── سلّم التأخير ────────────────────────────────────────────────────────────
/** شريحة تأخير: من `fromMinutes` دقيقة فأكتر → يتخصم `deductionDays` من اليوم. */
export interface LateTier {
  fromMinutes: number;
  deductionDays: number;
}

// ── شرائح العمولة ───────────────────────────────────────────────────────────
/**
 * شريحة عمولة على ترتيب التاسك في الشهر (1-based، شامل الطرفين).
 * `toTask: null` = الشريحة الأخيرة المفتوحة.
 *
 * العمولة **تصاعدية بالشرائح** (قرار المالك): كل تاسك بياخد نسبة الشريحة
 * اللي وقع فيها هو — مش نسبة واحدة على الشهر كله.
 */
export interface CommissionTier {
  fromTask: number;
  toTask: number | null;
  percent: number;
}

// ── الإعدادات الكاملة ───────────────────────────────────────────────────────
export interface AttendanceSettings {
  /** القفل الرئيسي — لو false النظام كله بيتسجّل بس من غير أي خصم. */
  systemEnabled: boolean;

  // الموقع
  locations: OfficeLocation[];
  /** أسوأ دقة GPS نقبلها. أوحش من كده = «موقع غير مؤكد» (مش رفض). */
  maxGpsAccuracyMeters: number;

  // التوقيت والتأخير
  /** التأخير اللي لسه بيتحسب «في الميعاد» — مفيش خصم ولا علامة تأخير. */
  graceMinutes: number;
  /** مرتّبة تصاعدياً. أول شريحة لازم تبدأ بعد graceMinutes. */
  lateTiers: LateTier[];
  /** بعد الحد ده الحضور بيتقفل ويفضل غياب (يحتاج تدخل المدير). */
  lateCutoffMinutes: number;
  /** «مد ربع ساعة» — سماح إضافي يطلبه الموظف بنفسه. */
  lateExtensionMinutes: number;

  // الانصراف
  earlyLeaveEnabled: boolean;
  /** نسي الانصراف: اليوم يتقفل تلقائي على ميعاد الشيفت، **بدون خصم** (قرار المالك). */
  autoCheckoutPenaltyDays: number;

  // الغياب
  /** أول يوم غياب في الشهر. */
  absentFirstDays: number;
  /** من تاني يوم غياب في نفس الشهر وطالع. */
  absentRepeatDays: number;
  /**
   * سقف خصم اليوم الواحد من (تأخير + انصراف بدري + نقص ساعات).
   * الغياب بند منفصل وخارج السقف ده — عشان «يومين» تفضل يومين.
   */
  maxDailyDeductionDays: number;

  // ساعات الأون سكرين
  /** الهدف اليومي الافتراضي بالساعات (يتخصّص لكل موظف). */
  defaultTargetHours: number;
  /** نقص أقل من كده ميتخصمش. */
  hoursShortfallGraceMinutes: number;

  // مخالفات الرد
  slaEnabled: boolean;
  /** تنبيه للموظف. */
  slaWarnMinutes: number;
  /** تصعيد للمالك + تسجيل مخالفة. */
  slaEscalateMinutes: number;
  /** كل كام مخالفة في الشهر = خصم واحد. */
  slaViolationsPerPenalty: number;
  /** قيمة الخصم بالجنيه. 0 = تسجيل بس من غير خصم. */
  slaPenaltyAmount: number;
  /** رقم واتساب المالك للتصعيد (بصيغة دولية). فاضي = إشعار داش بورد بس. */
  slaOwnerWhatsapp: string;

  // الإجازات
  /** الإجازة الأسبوعية العامة (يتخصّص لكل موظف). */
  weeklyOffDays: DayOfWeek[];
  /** أجازات رسمية مدفوعة — 'YYYY-MM-DD'. */
  holidays: string[];

  // العمولة
  commissionTiers: CommissionTier[];
}

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  systemEnabled: true,

  locations: [],
  maxGpsAccuracyMeters: 200,

  graceMinutes: 9,
  lateTiers: [
    { fromMinutes: 10, deductionDays: 0.25 },
    { fromMinutes: 60, deductionDays: 0.5 },
    { fromMinutes: 120, deductionDays: 1 },
  ],
  lateCutoffMinutes: 120,
  lateExtensionMinutes: 15,

  earlyLeaveEnabled: true,
  autoCheckoutPenaltyDays: 0,

  absentFirstDays: 2,
  absentRepeatDays: 4,
  maxDailyDeductionDays: 1,

  defaultTargetHours: 6,
  hoursShortfallGraceMinutes: 30,

  slaEnabled: true,
  slaWarnMinutes: 10,
  slaEscalateMinutes: 15,
  slaViolationsPerPenalty: 20,
  slaPenaltyAmount: 0,
  slaOwnerWhatsapp: '',

  weeklyOffDays: ['friday'],
  holidays: [],

  commissionTiers: [
    { fromTask: 22, toTask: 50, percent: 3 },
    { fromTask: 51, toTask: 100, percent: 5 },
    { fromTask: 101, toTask: 150, percent: 6 },
    { fromTask: 151, toTask: null, percent: 7 },
  ],
};

/**
 * دمج مستند محفوظ (ممكن يكون ناقص حقول أو فيه حقول قديمة) مع الافتراضي.
 * دمج سطحي عن قصد: المصفوفات (الشرائح/المواقع/الأجازات) بتتبدل بالكامل مش بتتدمج —
 * لأن دمج عناصر المصفوفات هيخلي حذف شريحة من الواجهة مستحيل.
 */
export function mergeAttendanceSettings(raw: Partial<AttendanceSettings> | null | undefined): AttendanceSettings {
  if (!raw) return { ...DEFAULT_ATTENDANCE_SETTINGS };
  const out = { ...DEFAULT_ATTENDANCE_SETTINGS, ...raw };
  // مصفوفة فاضية = اختيار صريح؛ مصفوفة غير موجودة/غلط = ارجع للافتراضي.
  if (!Array.isArray(raw.lateTiers) || raw.lateTiers.length === 0) out.lateTiers = DEFAULT_ATTENDANCE_SETTINGS.lateTiers;
  if (!Array.isArray(raw.commissionTiers) || raw.commissionTiers.length === 0) out.commissionTiers = DEFAULT_ATTENDANCE_SETTINGS.commissionTiers;
  if (!Array.isArray(raw.locations)) out.locations = [];
  if (!Array.isArray(raw.holidays)) out.holidays = [];
  if (!Array.isArray(raw.weeklyOffDays)) out.weeklyOffDays = DEFAULT_ATTENDANCE_SETTINGS.weeklyOffDays;
  // الشرائح لازم تكون مرتّبة عشان دوال البحث تحت تشتغل صح مهما كان ترتيب الإدخال.
  out.lateTiers = [...out.lateTiers].sort((a, b) => a.fromMinutes - b.fromMinutes);
  out.commissionTiers = [...out.commissionTiers].sort((a, b) => a.fromTask - b.fromTask);
  return out;
}

// ── حسابات نقية ─────────────────────────────────────────────────────────────

/** خصم التأخير باليوم (0 / 0.25 / 0.5 / 1) حسب السلّم. */
export function lateDeductionDays(lateMinutes: number, s: AttendanceSettings): number {
  if (!(lateMinutes > 0) || lateMinutes <= s.graceMinutes) return 0;
  let days = 0;
  for (const tier of s.lateTiers) {
    if (lateMinutes >= tier.fromMinutes) days = tier.deductionDays;
    else break; // مرتّبة تصاعدياً
  }
  return days;
}

/** خصم الانصراف البدري — نفس سلّم التأخير (قرار المالك). */
export function earlyLeaveDeductionDays(earlyMinutes: number, s: AttendanceSettings): number {
  if (!s.earlyLeaveEnabled) return 0;
  return lateDeductionDays(earlyMinutes, s);
}

/**
 * خصم يوم غياب واحد — `priorAbsences` = عدد أيام الغياب اللي قبله في نفس الشهر.
 * أول غياب = absentFirstDays، وأي غياب بعده = absentRepeatDays (قرار المالك).
 */
export function absentDeductionDays(priorAbsences: number, s: AttendanceSettings): number {
  return priorAbsences <= 0 ? s.absentFirstDays : s.absentRepeatDays;
}

/** خصم نقص ساعات الأون سكرين بالـ«جزء من اليوم» (بعد السماح). */
export function hoursShortfallDeductionDays(
  actualMinutes: number,
  targetHours: number,
  s: AttendanceSettings,
): number {
  const targetMinutes = Math.max(0, targetHours) * 60;
  if (targetMinutes <= 0) return 0;
  const shortfall = targetMinutes - Math.max(0, actualMinutes);
  if (shortfall <= s.hoursShortfallGraceMinutes) return 0;
  return Math.min(1, shortfall / targetMinutes);
}

/** المسافة بالمتر بين نقطتين (Haversine). */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface LocationVerdict {
  verified: boolean;
  /** أقرب مكتب (لو فيه مكاتب متسجّلة). */
  locationId: string | null;
  locationLabel: string | null;
  distanceMeters: number | null;
  reason: 'ok' | 'no-locations-configured' | 'out-of-range' | 'poor-accuracy' | 'no-fix';
}

/**
 * هل الإحداثيات دي جوّه أي مكتب؟
 *
 * ⚠️ لازم تتنادى على **السيرفر** بس. لو المتصفح هو اللي قرر «أنا في المكتب»
 * يبقى أي حد يقدر يزوّرها بطلب HTTP واحد. المتصفح بيبعت الإحداثيات الخام وبس.
 *
 * دقة الـGPS بتتضاف للنطاق (مش بتترفض) — جهاز دقته 80 متر واقف على بعد 170 متر
 * من مكتب نصف قطره 150 ممكن يكون جوّه فعلاً؛ الرفض هنا كان هيغلط في ناس حاضرة.
 * الحماية من الدقة الوحشة جداً في `maxGpsAccuracyMeters`.
 */
export function verifyLocation(
  fix: { lat: number; lng: number; accuracy?: number | null } | null | undefined,
  s: AttendanceSettings,
): LocationVerdict {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) {
    return { verified: false, locationId: null, locationLabel: null, distanceMeters: null, reason: 'no-fix' };
  }
  if (s.locations.length === 0) {
    // مفيش مكاتب متسجّلة لسه → مينفعش نقول «بره النطاق»، ده إعداد ناقص مش مخالفة.
    return { verified: false, locationId: null, locationLabel: null, distanceMeters: null, reason: 'no-locations-configured' };
  }

  let best: { loc: OfficeLocation; dist: number } | null = null;
  for (const loc of s.locations) {
    const dist = distanceMeters(fix, loc);
    if (!best || dist < best.dist) best = { loc, dist };
  }
  if (!best) {
    return { verified: false, locationId: null, locationLabel: null, distanceMeters: null, reason: 'no-locations-configured' };
  }

  const accuracy = Number.isFinite(fix.accuracy) ? Math.max(0, Number(fix.accuracy)) : 0;
  const common = { locationId: best.loc.id, locationLabel: best.loc.label, distanceMeters: Math.round(best.dist) };

  if (accuracy > s.maxGpsAccuracyMeters) {
    return { verified: false, ...common, reason: 'poor-accuracy' };
  }
  if (best.dist <= best.loc.radiusMeters + accuracy) {
    return { verified: true, ...common, reason: 'ok' };
  }
  return { verified: false, ...common, reason: 'out-of-range' };
}

export const LOCATION_REASON_AR: Record<LocationVerdict['reason'], string> = {
  'ok': 'داخل نطاق المكتب',
  'no-locations-configured': 'مفيش مكتب متسجّل في الإعدادات',
  'out-of-range': 'بره نطاق المكتب',
  'poor-accuracy': 'دقة تحديد الموقع ضعيفة',
  'no-fix': 'الموقع مش متاح (الإذن مرفوض أو الجهاز مش بيحدّد)',
};
