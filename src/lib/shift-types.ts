export type DayOfWeek = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';
export type ShiftName = 'morning' | 'evening' | 'night';

export interface ShiftConfig {
  morning: { startHour: number; endHour: number };
  evening: { startHour: number; endHour: number };
  night: { startHour: number; endHour: number };
  timezone: string;
  escalationMinutes: number;
  adminAlertThreshold: number;
}

/**
 * Evening starts at 16:00 (owner decision 2026-08-04, "من الساعة 4 مساءً"), moved up from 17:00.
 * 17:00 Cairo is the single busiest hour of the whole day (105 inbound messages in the last 100
 * conversations) and 16:00 is second at 78 — both were falling into the tail of `morning`, whose
 * roster is empty by then. Combined with eveningAiEnabled this gives the AI an unbroken
 * 16:00 → 08:00 window. 08:00–09:00 remains outside every shift (`shift === null`), which
 * findBestModerator already routes to the AI, so there is no coverage hole.
 */
export const DEFAULT_SHIFT_CONFIG: ShiftConfig = {
  morning: { startHour: 9, endHour: 16 },
  evening: { startHour: 16, endHour: 24 },
  night: { startHour: 0, endHour: 8 },
  timezone: 'Africa/Cairo',
  escalationMinutes: 10,
  adminAlertThreshold: 3,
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
