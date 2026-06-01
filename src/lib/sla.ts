import type { Service } from '@/lib/types';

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

const STYLES: Record<UrgencyBucket, Pick<DeadlineUrgency, 'colorClass' | 'borderClass' | 'icon'>> = {
  safe:     { colorClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400', borderClass: 'border-l-emerald-500', icon: 'shield' },
  warning:  { colorClass: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400',         borderClass: 'border-l-amber-500',   icon: 'clock' },
  critical: { colorClass: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',                 borderClass: 'border-l-red-500',     icon: 'alert-triangle' },
  overdue:  { colorClass: 'bg-red-200 text-red-800 dark:bg-red-900/50 dark:text-red-300',                 borderClass: 'border-l-red-700',     icon: 'alert-octagon' },
  neutral:  { colorClass: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',            borderClass: 'border-l-slate-300 dark:border-l-slate-700', icon: 'check' },
};

export interface UrgencyInput {
  dueDate: any;
  status?: string;
  services?: Service[] | null;
  completedAt?: any;
  now?: number;
}

export function getDeadlineUrgency({ dueDate, status, services, now }: UrgencyInput): DeadlineUrgency {
  const slaHours = parseDeliveryHours(services);
  const base = (bucket: UrgencyBucket, label: string, remaining: string, msRemaining: number, ratioElapsed: number): DeadlineUrgency => ({
    bucket, label, remaining, msRemaining, ratioElapsed, slaHours, ...STYLES[bucket],
  });

  // Finished tasks carry no time pressure.
  if (status === 'done' || status === 'cancelled') {
    return base('neutral', status === 'done' ? 'مكتملة' : 'ملغاة', '', 0, 1);
  }

  const dueMs = toMs(dueDate);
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
