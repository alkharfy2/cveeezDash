export type DayOfWeek = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';
export type ShiftName = 'morning' | 'evening' | 'night';

export interface ShiftHours {
  startHour: number;
  endHour: number;
  /**
   * آخر ساعة زرار «تسجيل الانصراف» بيفضل متاح فيها (قرار المالك، أكتوبر 2026: الصباحي
   * لحد 7 بالليل). بعدها اليوم بيتقفل تلقائي على نهاية الشيفت. مش موجود = نهاية الشيفت.
   */
  checkoutUntilHour?: number;
}

export interface ShiftConfig {
  morning: ShiftHours;
  evening: ShiftHours;
  night: ShiftHours;
  timezone: string;
  escalationMinutes: number;
  adminAlertThreshold: number;
}

/** آخر ساعة للانصراف — محصورة بين نهاية الشيفت و24 (اليوم بيتقفل على منتصف الليل). */
export function checkoutUntilHourOf(s: ShiftHours): number {
  const v = Number(s.checkoutUntilHour);
  return Number.isFinite(v) ? Math.min(24, Math.max(s.endHour, v)) : s.endHour;
}

/**
 * مواعيد الشيفتات (قرار المالك، أغسطس 2026):
 *   صباحي  9:00 → 17:00  — من المكتب، إجازة الجمعة، 8 ساعات
 *   مسائي 17:00 → 24:00  — من البيت، 7 ساعات
 *   ليلي   0:00 → 8:00   — الـAI لوحده
 *
 * ⚠️ التغيير ده بيرجّع المسائي من 16:00 لـ17:00. الـ16:00 كان قرار أغسطس 4 لما
 * المودريتورز المسائيين ساب الشغل والساعة دي كانت من أزحم ساعات اليوم بلا حد —
 * فاتحوّلت للـAI. دلوقتي في فريق مسائي فعلي بيبدأ 5، والساعة 16:00–17:00 رجعت
 * للشيفت الصباحي اللي بيمتد لـ5.
 *
 * الفجوة 08:00–09:00 لسه بره كل الشيفتات (`shift === null`)، و`findBestModerator`
 * بيوجّهها للـAI — مفيش ثقب تغطية.
 *
 * ⚠️ ده الافتراضي بس. لو فيه مستند محفوظ في `shift_settings/config` هو اللي
 * بيغلب — لازم يتظبط من صفحة الشيفتات كمان، وإلا التغيير ده مش هيبان في الإنتاج.
 * ده اللي حصل فعلاً: المستند فضل 8→16 / 16→24 من أغسطس لحد 14 أكتوبر، فكل حضور
 * 9:00 أو 17:00 اتسجّل «متأخر ساعة». اتصلّح بـ scripts/attendance-shift-hours-fix.mts.
 */
export const DEFAULT_SHIFT_CONFIG: ShiftConfig = {
  morning: { startHour: 9, endHour: 17, checkoutUntilHour: 19 },
  evening: { startHour: 17, endHour: 24 },
  night: { startHour: 0, endHour: 8 },
  timezone: 'Africa/Cairo',
  escalationMinutes: 10,
  adminAlertThreshold: 3,
};

/**
 * هدف ساعات الشاشة لكل شيفت (قرار المالك، أغسطس 2026).
 *
 * الصباحي 9→5 = 8 ساعات كاملة، والمسائي 5→12 = 7. الرقمين مختلفين لأن الشيفتين
 * مختلفين في الطول أصلاً — رقم واحد للاتنين كان هيخصم من موظف الصباح على ساعة
 * هو أصلاً مش مطالب بيها، أو يسيب موظف المساء بساعة مجانية.
 *
 * ده الافتراضي حسب الشيفت؛ `attendanceProfile.onScreenTargetHours` لكل موظف
 * بيغلبه لو المدير حطّه صراحة.
 */
export const SHIFT_TARGET_HOURS: Record<ShiftName, number> = {
  morning: 8,
  evening: 7,
  night: 0, // الـAI بيغطّي الليل — مفيش بني آدم مطالب بساعات
};

export type DaySchedule = Partial<Record<ShiftName, boolean>>;
export type WeekSchedule = Partial<Record<DayOfWeek, DaySchedule>>;

export const DAY_LABELS_AR: Record<DayOfWeek, string> = {
  saturday: 'السبت',
  sunday: 'الأحد',
  monday: 'الاثنين',
  tuesday: 'الثلاثاء',
  wednesday: 'الأربعاء',
  thursday: 'الخميس',
  friday: 'الجمعة',
};

export const SHIFT_LABELS_AR: Record<ShiftName, string> = {
  morning: '🌅 صباحي',
  evening: '🌆 مسائي',
  night: '🌙 ليلي',
};

export const DAYS_ORDERED: DayOfWeek[] = [
  'saturday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
];
