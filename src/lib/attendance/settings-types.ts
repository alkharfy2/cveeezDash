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

/**
 * شريحة غياب: من الغياب رقم `fromAbsence` في الشهر فأكتر → `deductionDays` يوم خصم.
 * مرتّبة تصاعدياً، وآخر شريحة بتفضل سارية على كل غياب بعديها.
 *
 * سلّم المالك (أغسطس 2026): غياب 1 و2 = يومين لكل واحد، ومن التالت وطالع = 4 أيام.
 * الشكل ده بيوسّع `absentFirstDays`/`absentRepeatDays` القديمين اللي مكانوش بيعرفوا
 * غير درجتين — «الأولى» و«أي حاجة بعدها» — فما كانش ينفع يعبّروا عن 2/2/4.
 */
export interface AbsentTier {
  fromAbsence: number;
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
  /** Legacy WhatsApp attendance interception; opt-in by an admin only. */
  whatsappCheckInEnabled: boolean;

  // الموقع
  locations: OfficeLocation[];
  /** أسوأ دقة GPS نقبلها. أوحش من كده = «موقع غير مؤكد» (مش رفض). */
  maxGpsAccuracyMeters: number;

  // التوقيت والتأخير
  /** التأخير اللي لسه بيتحسب «في الميعاد» — مفيش خصم ولا علامة تأخير. */
  graceMinutes: number;
  /** مرتّبة تصاعدياً. أول شريحة لازم تبدأ بعد graceMinutes. */
  lateTiers: LateTier[];

  // ── بنك التأخير الشهري ──────────────────────────────────────────────────
  /**
   * «هنديها ساعة على إجمالي الشهر» (قرار المالك، أغسطس 2026).
   *
   * التأخير الخفيف — من بعد السماح لحد `lateBankBandMaxMinutes` — مش بيتخصم على
   * طول: بياكل من رصيد شهري بالدقايق. طول ما فيه رصيد اليوم بيعدّي بلا خصم؛ أول ما
   * الرصيد يخلص، أي تأخير جديد في نفس النطاق بيتخصم من سلّم `lateTiers` زي أي تأخير.
   *
   * النطاق بيقف عند `lateBankBandMaxMinutes` عن قصد: التأخير الكبير (بعد النطاق ده)
   * بيتخصم فوراً ومبياكلش من الرصيد. لو كان بياكل منه، تأخير واحد ساعتين كان هيبلع
   * رصيد الشهر كله ويحوّل السماح لعقوبة مستخبية على باقي الشهر.
   *
   * 0 = البنك مقفول (سلوك النظام قبل أغسطس 2026).
   */
  lateBankMonthlyMinutes: number;
  /** آخر دقيقة تأخير لسه بتاكل من الرصيد. أوحش من كده = خصم فوري بالسلّم. */
  lateBankBandMaxMinutes: number;
  /** بعد الحد ده الحضور بيتقفل ويفضل غياب (يحتاج تدخل المدير). */
  lateCutoffMinutes: number;
  /** «مد ربع ساعة» — سماح إضافي يطلبه الموظف بنفسه. */
  lateExtensionMinutes: number;

  // الانصراف
  earlyLeaveEnabled: boolean;
  /** @deprecated عمره ما اتقرا — اتبدل بـ`autoCheckoutPenaltyMinutes`. */
  autoCheckoutPenaltyDays: number;
  /**
   * نسي الانصراف (قرار المالك، أكتوبر 2026 — كان «بدون خصم» قبل كده): اليوم اللي بيتقفل
   * لوحده بيتخصم عليه الدقايق دي، كجزء من اليوم بحسب طول شيفته (ساعة من شيفت 8 ساعات =
   * ⅛ يوم). جوّه سقف اليوم. 0 = من غير خصم.
   */
  autoCheckoutPenaltyMinutes: number;

  // الغياب
  /**
   * سلّم الغياب بالشرائح — بيحل محل `absentFirstDays`/`absentRepeatDays`.
   * الحقلين القدام لسه موجودين للترحيل بس (`mergeAttendanceSettings` بيبني منهم
   * سلّم درجتين لو المستند المحفوظ لسه ما اتحدّثش).
   */
  absentTiers: AbsentTier[];
  /** @deprecated اتبدل بـ`absentTiers` — موجود للترحيل من المستندات القديمة. */
  absentFirstDays: number;
  /** @deprecated اتبدل بـ`absentTiers` — موجود للترحيل من المستندات القديمة. */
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
  /**
   * إزاي الشرائح بتتقرا (قرار المالك، سبتمبر 2026):
   *  - `slab`        = **النظام الحالي**. عدد تاسكات الشهر بيحدّد شريحة واحدة، ونسبتها
   *                    بتتطبّق على صافي ربح الشهر كله. اللي في جدول المالك بالحرف.
   *  - `progressive` = النظام القديم (يونيو–أغسطس 2026). كل تاسك بياخد نسبة الشريحة
   *                    اللي وقع فيها **ترتيبه** هو.
   *
   * الشهور اللي قبل `SLAB_COMMISSION_FROM_YM` بتتحسب `progressive` غصب مهما كان
   * الإعداد ده — تغيير الطريقة بأثر رجعي كان هيعيد كتابة مرتبات اتدفعت خلاص.
   */
  commissionMode: 'slab' | 'progressive';
}

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  systemEnabled: true,
  whatsappCheckInEnabled: false,

  locations: [],
  maxGpsAccuracyMeters: 200,

  // سلّم المالك (أغسطس 2026) لشيفت بيبدأ 9:00 —
  //   لحد 9:20 (20د)    → مفيش خصم خالص
  //   9:21–9:30 (21–30) → من رصيد البنك الشهري، وبعد ما يخلص ربع يوم
  //   9:31–10:00 (31–60) → ربع يوم
  //   10:01–11:00 (61–120) → نص يوم
  //   بعد 11:00 (121+)   → يوم كامل
  graceMinutes: 20,
  lateTiers: [
    { fromMinutes: 31, deductionDays: 0.25 },
    { fromMinutes: 61, deductionDays: 0.5 },
    { fromMinutes: 121, deductionDays: 1 },
  ],
  lateBankMonthlyMinutes: 60,
  lateBankBandMaxMinutes: 30,
  // ⚠️ لازم يفضل **أكبر** من آخر شريحة تأخير (121). الحد ده بيقفل تسجيل الحضور
  // ويسيب اليوم غياب، فلو فضل 120 زي الأول، شريحة «يوم كامل» عمرها ما كانت هتشتغل:
  // اللي بيجي 11:05 كان هيتقفل عليه التسجيل ويتحسب غياب (يومين) بدل يوم واحد.
  lateCutoffMinutes: 240,
  lateExtensionMinutes: 15,

  earlyLeaveEnabled: true,
  autoCheckoutPenaltyDays: 0,
  autoCheckoutPenaltyMinutes: 60,

  // غياب 1 و2 = يومين لكل واحد، ومن التالت وطالع = 4 أيام (قرار المالك).
  absentTiers: [
    { fromAbsence: 1, deductionDays: 2 },
    { fromAbsence: 3, deductionDays: 4 },
  ],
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

  // جدول المالك (أغسطس 2026) — أقل من 25 تاسك = مفيش عمولة، والسقف 7%.
  // 115–129 و«130 أو أكتر» نسبتهم واحدة (7%) فاتدمجوا في شريحة مفتوحة واحدة.
  commissionTiers: [
    { fromTask: 25, toTask: 39, percent: 1 },
    { fromTask: 40, toTask: 54, percent: 2 },
    { fromTask: 55, toTask: 69, percent: 3 },
    { fromTask: 70, toTask: 84, percent: 4 },
    { fromTask: 85, toTask: 99, percent: 5 },
    { fromTask: 100, toTask: 114, percent: 6 },
    { fromTask: 115, toTask: null, percent: 7 },
  ],
  // تصاعدي (قرار المالك، أغسطس 2026 — تصحيح): كل تاسك بياخد نسبة الشريحة اللي
  // وقع فيها **ترتيبه** هو. يعني مودريتور عمل 100 تاسك: أول 24 بصفر، ومن 25 لـ39
  // بـ1%، ومن 40 لـ54 بـ2%، وهكذا — مش نسبة واحدة على الشهر كله.
  //
  // الشرايح (slab) اتجرّبت واتشالت: هي بتخلق حافة حادة عند كل حد (تاسك واحد عند
  // 115 كان قيمته ~424 ج)، وبتدي فلوس أقل بكتير عند نفس العدد لأن الشرايح
  // الأولانية 1% و2% بتتطبّق على الشهر كله بدل ما تتطبّق على مداها هي بس.
  commissionMode: 'progressive',
};

/**
 * دمج مستند محفوظ (ممكن يكون ناقص حقول أو فيه حقول قديمة) مع الافتراضي.
 * دمج سطحي عن قصد: المصفوفات (الشرائح/المواقع/الأجازات) بتتبدل بالكامل مش بتتدمج —
 * لأن دمج عناصر المصفوفات هيخلي حذف شريحة من الواجهة مستحيل.
 */
export function mergeAttendanceSettings(raw: Partial<AttendanceSettings> | null | undefined): AttendanceSettings {
  if (!raw) return { ...DEFAULT_ATTENDANCE_SETTINGS };
  const out = { ...DEFAULT_ATTENDANCE_SETTINGS, ...raw };
  out.whatsappCheckInEnabled = raw.whatsappCheckInEnabled === true;
  // مصفوفة فاضية = اختيار صريح؛ مصفوفة غير موجودة/غلط = ارجع للافتراضي.
  if (!Array.isArray(raw.lateTiers) || raw.lateTiers.length === 0) out.lateTiers = DEFAULT_ATTENDANCE_SETTINGS.lateTiers;
  if (!Array.isArray(raw.commissionTiers) || raw.commissionTiers.length === 0) out.commissionTiers = DEFAULT_ATTENDANCE_SETTINGS.commissionTiers;
  // ترحيل سلّم الغياب: مستند محفوظ قبل أغسطس 2026 عنده الرقمين القدام بس. بنبني منهم
  // سلّم درجتين بنفس معناهم بالظبط (الأولى / أي حاجة بعدها) — مش بنفرض عليه سلّم
  // المالك الجديد، لأن ده كان هيغيّر خصم شهر شغّال من غير ما حد يطلب.
  if (!Array.isArray(raw.absentTiers) || raw.absentTiers.length === 0) {
    out.absentTiers = (typeof raw.absentFirstDays === 'number' || typeof raw.absentRepeatDays === 'number')
      ? [
          { fromAbsence: 1, deductionDays: raw.absentFirstDays ?? DEFAULT_ATTENDANCE_SETTINGS.absentFirstDays },
          { fromAbsence: 2, deductionDays: raw.absentRepeatDays ?? DEFAULT_ATTENDANCE_SETTINGS.absentRepeatDays },
        ]
      : DEFAULT_ATTENDANCE_SETTINGS.absentTiers;
  }
  if (raw.commissionMode !== 'slab' && raw.commissionMode !== 'progressive') {
    out.commissionMode = DEFAULT_ATTENDANCE_SETTINGS.commissionMode;
  }
  if (!Array.isArray(raw.locations)) out.locations = [];
  if (!Array.isArray(raw.holidays)) out.holidays = [];
  if (!Array.isArray(raw.weeklyOffDays)) out.weeklyOffDays = DEFAULT_ATTENDANCE_SETTINGS.weeklyOffDays;
  // الشرائح لازم تكون مرتّبة عشان دوال البحث تحت تشتغل صح مهما كان ترتيب الإدخال.
  out.lateTiers = [...out.lateTiers].sort((a, b) => a.fromMinutes - b.fromMinutes);
  out.absentTiers = [...out.absentTiers].sort((a, b) => a.fromAbsence - b.fromAbsence);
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
 * بيرجّع شريحة الغياب رقم `priorAbsences + 1` من `absentTiers` (آخر شريحة بتفضل
 * سارية على كل اللي بعدها).
 */
export function absentDeductionDays(priorAbsences: number, s: AttendanceSettings): number {
  const n = Math.max(0, priorAbsences) + 1; // ترتيب الغياب ده في الشهر (1-based)
  const tiers = s.absentTiers;
  if (!tiers || tiers.length === 0) {
    // مفيش سلّم متسجّل — ارجع للحقلين القدام بدل ما نطلع صفر ونلغي الخصم بالسكوت.
    return n <= 1 ? s.absentFirstDays : s.absentRepeatDays;
  }
  let days = tiers[0].deductionDays;
  for (const t of tiers) {
    if (n >= t.fromAbsence) days = t.deductionDays;
    else break; // مرتّبة تصاعدياً
  }
  return days;
}

/**
 * التأخير الخفيف اللي بياكل من الرصيد الشهري بدل ما يتخصم.
 *
 * بيرجّع الدقايق اللي المفروض تتخصم من الرصيد — صفر لو التأخير جوّه السماح أصلاً
 * (مفيش حاجة تتخصم) أو أكبر من نطاق البنك (بيتخصم فوراً بالسلّم ومبياكلش رصيد).
 */
export function lateBankableMinutes(lateMinutes: number, s: AttendanceSettings): number {
  if (!(s.lateBankMonthlyMinutes > 0)) return 0;
  if (lateMinutes <= s.graceMinutes) return 0;
  if (lateMinutes > s.lateBankBandMaxMinutes) return 0;
  return lateMinutes - s.graceMinutes;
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
  /**
   * الأماكن المسموح للموظف ده يسجّل منها. فاضية/غير موجودة = أي مكان مسجّل
   * (السلوك القديم — مناسب لمكتب مشترك).
   *
   * ⚠️ الحقل ده هو اللي بيمنع ثغرة الشيفت المسائي: النظام الجديد بيسجّل **بيت**
   * كل مودريتور كـ«مكان»، والدالة دي بتقبل **أقرب** مكان من القايمة كلها — يعني
   * من غير التقييد ده، مودريتور يقدر يسجّل حضور من بيت زميله ويعدّي.
   */
  allowedLocationIds?: string[] | null,
): LocationVerdict {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) {
    return { verified: false, locationId: null, locationLabel: null, distanceMeters: null, reason: 'no-fix' };
  }
  const allowed = Array.isArray(allowedLocationIds) && allowedLocationIds.length > 0
    ? s.locations.filter((l) => allowedLocationIds.includes(l.id))
    : s.locations;
  if (allowed.length === 0) {
    // مفيش مكاتب متسجّلة لسه (أو الموظف مربوط بمكان اتمسح) → مينفعش نقول «بره
    // النطاق»، ده إعداد ناقص مش مخالفة.
    return { verified: false, locationId: null, locationLabel: null, distanceMeters: null, reason: 'no-locations-configured' };
  }

  let best: { loc: OfficeLocation; dist: number } | null = null;
  for (const loc of allowed) {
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
