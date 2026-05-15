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

export const DEFAULT_SHIFT_CONFIG: ShiftConfig = {
  morning: { startHour: 9, endHour: 17 },
  evening: { startHour: 17, endHour: 24 },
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
