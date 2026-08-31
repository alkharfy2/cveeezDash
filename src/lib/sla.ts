import type { Service } from '@/lib/types';
import { taskInternalSlaHours } from '@/lib/service-routing';

/**
 * Deadline / SLA urgency helper — shared across task lists, the designer
 * dashboard and the task detail view so green→amber→red coloring stays DRY.
 *
 * The window basis is the service delivery time (3h..72h). `dueDate` is already
 * computed at task-creation as `taskDate + max(deliveryTime hours)`
 * (src/app/dashboard/create-task/page.tsx), so we can recover the SLA window
 * length and express urgency as a fraction of that window — which is fair for a
 * 3h task and a 72h task alike — plus absolute floors near the end.
 */

export type UrgencyBucket = 'safe' | 'warning' | 'critical' | 'overdue' | 'neutral';

export interface DeadlineUrgency {
  bucket: UrgencyBucket;
  /** Arabic label, e.g. "متبقٍ 4س 20د" / "متأخرة 1س" / "مكتملة". */
  label: string;
  /** Short remaining duration, e.g. "4س 20د" (no prefix). Empty for neutral. */
  remaining: string;
  msRemaining: number;
  /** 0..1+ fraction of the SLA window elapsed (can exceed 1 when overdue). */
  ratioElapsed: number;
  slaHours: number;
  /** Tailwind classes for a pill/badge (text + bg). */
  colorClass: string;
  /** Tailwind class for a colored left border on cards. */
  borderClass: string;
  /** Icon key the UI maps to a lucide icon. */
  icon: 'check' | 'shield' | 'clock' | 'alert-triangle' | 'alert-octagon';
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * LinkedIn-profile services are fulfilled over a fixed 10-day window. The
 * delivery-time dropdown only goes up to 72h, so without this override a
 * LinkedIn task would be flagged "متأخرة" after a couple of days and the delay
 * alerts would fire far too early. When a task contains ANY LinkedIn service the
 * whole SLA window becomes 10 days, so day-8 reads as "متبقٍ يومان" and the
 * overdue/escalation logic only triggers after the real 10-day deadline.
 */
export const LINKEDIN_SLA_HOURS = 240; // 10 days

/** True when a service is a LinkedIn-profile service (tolerant of spelling variants). */
export function isLinkedInService(service?: { type?: string } | null): boolean {
  const t = String(service?.type ?? '').toLowerCase();
  return t.includes('linkedin') || t.includes('لينكد');
}

/** True when any of the task's services is a LinkedIn-profile service. */
export function servicesIncludeLinkedIn(services?: Service[] | null): boolean {
  return Array.isArray(services) && services.some((s) => isLinkedInService(s));
}

/**
 * SLA window length (hours) for a task's services: a fixed 10 days for any
 * LinkedIn-profile service, otherwise the max delivery-time across services.
 * This is the single source of truth — task creation derives `dueDate` from it
 * and the urgency/escalation logic sizes its window with it.
 */
export function effectiveSlaHours(services?: Service[] | null): number {
  if (servicesIncludeLinkedIn(services)) return LINKEDIN_SLA_HOURS;
  return parseDeliveryHours(services);
}

/**
 * الهدف **الداخلي** بالساعات — مستقل تماماً عن `effectiveSlaHours`.
 *
 * `effectiveSlaHours` هو الوعد اللي العميل سمعه (3–72 ساعة، أو 10 أيام للينكدإن)
 * وهو اللي `dueDate` مبني عليه. الهدف الداخلي هو اللي الإدارة بتقيس بيه الفريق
 * (ساعتين للسيرة الذاتية، قرار المالك أغسطس 2026).
 *
 * الفصل بينهم مقصود ولازم يفضل: لو خلّينا `dueDate` نفسه ساعتين، كنا هنكون
 * وعدنا العميل بحاجة والنظام بيقيس عليها — وخدمة «التسليم المستعجل 3 ساعات
 * (+400 ج)» اللي لسه متباعة كانت هتبقى **أبطأ** من العادي. الهامش بين الوعد
 * والهدف هو شبكة الأمان.
 *
 * null = مفيش هدف داخلي مخصوص لنوع الخدمة ده.
 */
export function internalTargetHours(services?: Service[] | null): number | null {
  if (!Array.isArray(services) || services.length === 0) return null;
  return taskInternalSlaHours(services);
}

/** ms → "2ي 3س" / "4س 20د" / "35د" / "<1د". */
export function formatRemaining(ms: number): string {
  const abs = Math.abs(ms);
  const totalMin = Math.floor(abs / 60000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}ي ${hours}س`;
  if (hours > 0) return `${hours}س ${mins}د`;
  if (mins > 0) return `${mins}د`;
  return '<1د';
}

/** Max delivery-time hours across services (same parser as create-task). */
export function parseDeliveryHours(services?: Service[] | null): number {
  if (!services || services.length === 0) return 24;
  const hours = services.map((s) => {
    const m = String(s?.deliveryTime ?? '').match(/\d+/);
    return m ? parseInt(m[0], 10) : 24;
  });
  return Math.max(...hours);
}

function toMs(value: any): number | null {
  if (!value) return null;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value?.toDate === 'function') return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  const d = new Date(value).getTime();
  return Number.isNaN(d) ? null : d;
}

/**
 * Effective deadline (ms) for a task. For LinkedIn-profile services the real
 * deadline is `taskDate + 10 days`; the stored `dueDate` may pre-date this fix
 * (capped at the 72h dropdown max), so when `taskDate` is available we derive the
 * deadline from it. Falls back to the stored `dueDate` otherwise. This keeps the
 * UI/alerts correct for existing LinkedIn tasks even before the backfill runs.
 */
export function effectiveDueMs(input: { dueDate?: any; taskDate?: any; services?: Service[] | null }): number | null {
  if (servicesIncludeLinkedIn(input.services)) {
    const startMs = toMs(input.taskDate);
    if (startMs != null) return startMs + LINKEDIN_SLA_HOURS * HOUR_MS;
  }
  return toMs(input.dueDate);
}

const STYLES: Record<UrgencyBucket, Pick<DeadlineUrgency, 'colorClass' | 'borderClass' | 'icon'>> = {
  safe:     { colorClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400', borderClass: 'border-l-emerald-500', icon: 'shield' },
  warning:  { colorClass: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',         borderClass: 'border-l-amber-500',   icon: 'clock' },
  critical: { colorClass: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',                 borderClass: 'border-l-red-500',     icon: 'alert-triangle' },
  overdue:  { colorClass: 'bg-red-200 text-red-800 dark:bg-red-900/50 dark:text-red-300',                 borderClass: 'border-l-red-700',     icon: 'alert-octagon' },
  neutral:  { colorClass: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',            borderClass: 'border-l-slate-300 dark:border-l-slate-700', icon: 'check' },
};

export interface UrgencyInput {
  dueDate: any;
  /** Task start time — used to derive the real LinkedIn deadline (taskDate + 10d). */
  taskDate?: any;
  status?: string;
  services?: Service[] | null;
  completedAt?: any;
  now?: number;
}

export function getDeadlineUrgency({ dueDate, taskDate, status, services, now }: UrgencyInput): DeadlineUrgency {
  // LinkedIn services widen the window to 10 days (see effectiveSlaHours).
  const slaHours = effectiveSlaHours(services);
  const base = (bucket: UrgencyBucket, label: string, remaining: string, msRemaining: number, ratioElapsed: number): DeadlineUrgency => ({
    bucket, label, remaining, msRemaining, ratioElapsed, slaHours, ...STYLES[bucket],
  });

  // Finished tasks carry no time pressure.
  if (status === 'done' || status === 'cancelled') {
    return base('neutral', status === 'done' ? 'مكتملة' : 'ملغاة', '', 0, 1);
  }

  const dueMs = effectiveDueMs({ dueDate, taskDate, services });
  if (dueMs == null) return base('neutral', 'بدون موعد', '', 0, 0);

  const current = now ?? Date.now();
  const msRemaining = dueMs - current;
  const slaMs = slaHours * HOUR_MS;
  const ratioElapsed = slaMs > 0 ? 1 - msRemaining / slaMs : 1;
  const remaining = formatRemaining(msRemaining);

  if (msRemaining <= 0) return base('overdue', `متأخرة ${remaining}`, remaining, msRemaining, ratioElapsed);

  // Fraction-of-window buckets, fair across 3h..72h windows.
  let bucket: UrgencyBucket = 'safe';
  if (ratioElapsed >= 0.5) bucket = 'warning';
  if (ratioElapsed >= 0.8) bucket = 'critical';

  // Absolute floors so long windows still escalate near the very end.
  if (bucket === 'safe' && msRemaining <= 6 * HOUR_MS) bucket = 'warning';
  if (msRemaining <= 2 * HOUR_MS) bucket = 'critical';

  return base(bucket, `متبقٍ ${remaining}`, remaining, msRemaining, ratioElapsed);
}
