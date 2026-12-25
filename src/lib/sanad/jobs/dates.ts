/**
 * B4 — posting dates (PLAN.md v1.4 §4 B4, reviews W11/X7).
 *
 * JSearch's Egypt feed gives only a relative Arabic label («قبل يومين», «قبل ١٠ ساعات»). We keep the
 * label and the moment we observed it, turn it into the interval the post could have been published
 * in, and judge freshness on the OLDEST end of that interval — never re-anchoring an old label to
 * "now" (a cached «قبل يومين» read tomorrow is three days old, not two).
 *
 * Freshness (DECISIONS #21): < 72 hours counting working time only — Friday, Saturday and the
 * configured public holidays don't age a post — and at most 10 calendar days old.
 */
import { normalizeText } from '@/lib/funnel/arabic';
import { sanadLog } from '../redact';
import { businessStartOfDayMsForYmd, businessWeekday, businessYmd } from '@/lib/tz';

export type AgeUnit = 'minute' | 'hour' | 'day' | 'week' | 'month';

export interface RelativeAge {
  n: number;
  unit: AgeUnit;
  /** "30+ days ago": the real age may be anything above n. */
  openEnded: boolean;
}

const UNIT_MS: Record<AgeUnit, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
};

// The WHOLE label must match one of these anchored forms (normalizeText spelling: ة→ه, أ→ا, Latin
// digits). Anything else — compound ages ("3 days 2 hours ago"), spelled-out or vague quantities
// («قبل كام يوم», "few days ago") — is null, never a guess (review P5).
const AR_SINGULAR: Record<string, AgeUnit> = { دقيقه: 'minute', ساعه: 'hour', يوم: 'day', اسبوع: 'week', شهر: 'month' };
const AR_PLURAL: Record<string, AgeUnit> = { دقائق: 'minute', دقايق: 'minute', ساعات: 'hour', ايام: 'day', اسابيع: 'week', شهور: 'month', اشهر: 'month' };
const AR_DUAL: Record<string, AgeUnit> = { دقيقتين: 'minute', ساعتين: 'hour', يومين: 'day', اسبوعين: 'week', شهرين: 'month' };
const EN_UNIT: Record<string, AgeUnit> = { minute: 'minute', min: 'minute', hour: 'hour', hr: 'hour', day: 'day', week: 'week', month: 'month' };

const AR_RE = /^(?:قبل|منذ) (?:(\d{1,4})(\+)? )?(\p{L}+)(?: (?:واحد|واحده))?$/u;
const EN_RE = /^(?:posted )?(?:(\d{1,4})(\+)?|a|an|one) (minute|min|hour|hr|day|week|month)s? ago$/;
const TODAY_RE = /^(?:اليوم|النهارده|الان|منذ قليل|today|just posted|just now|posted today)$/;

/** Parses «قبل يومين», «قبل ٤ أيام», «قبل ٢٨ دقيقة», «اليوم», "2 days ago", "30+ days ago". Null when unsure. */
export function parseRelativeAge(label: string | null | undefined): RelativeAge | null {
  if (!label) return null;
  const t = normalizeText(String(label)).replace(/[^\p{L}\p{N}+ ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  // "Today": published within the last day — its oldest bound is a full day back.
  if (TODAY_RE.test(t)) return { n: 0, unit: 'day', openEnded: false };
  const ar = t.match(AR_RE);
  if (ar) {
    const [, num, plus, word] = ar;
    if (num) {
      const unit = AR_SINGULAR[word] ?? AR_PLURAL[word];
      return unit ? { n: Number(num), unit, openEnded: Boolean(plus) } : null;
    }
    if (AR_DUAL[word]) return { n: 2, unit: AR_DUAL[word], openEnded: false };
    if (AR_SINGULAR[word]) return { n: 1, unit: AR_SINGULAR[word], openEnded: false };
    return null;
  }
  const en = t.match(EN_RE);
  if (en) return { n: en[1] ? Number(en[1]) : 1, unit: EN_UNIT[en[3]], openEnded: Boolean(en[2]) };
  return null;
}

export interface PublicationInterval {
  /** Oldest possible publication instant — the one freshness is judged on. */
  earliestMs: number;
  /** Newest possible publication instant. */
  latestMs: number;
}

/**
 * The interval a label observed at `observedAtMs` can mean, assuming the source rounds DOWN
 * ("2 days" = between 2 and 3 days). An open-ended label has no defensible oldest bound.
 */
export function publicationInterval(age: RelativeAge, observedAtMs: number): PublicationInterval | null {
  if (age.openEnded) return null;
  const unit = UNIT_MS[age.unit];
  return { earliestMs: observedAtMs - (age.n + 1) * unit, latestMs: observedAtMs - age.n * unit };
}

/**
 * Egyptian public holidays as Cairo "YYYY-MM-DD". Approximate: Islamic dates depend on the moon and
 * the government often moves holidays to a Thursday or Sunday — verify against the cabinet's
 * announcement each year. Overridable from config (`sanad_config/holidays`).
 */
export const DEFAULT_EG_HOLIDAYS: readonly string[] = [
  // 2026 (review G6; most are past — kept so dates observed this year are judged right)
  '2026-01-07', '2026-01-25', '2026-03-20', '2026-03-21', '2026-03-22', '2026-04-13', '2026-04-25', '2026-05-01',
  '2026-05-26', '2026-05-27', '2026-05-28', '2026-05-29', '2026-06-16', '2026-06-30', '2026-07-23', '2026-08-26',
  '2026-10-06',
  // 2027
  '2027-01-07', // Coptic Christmas
  '2027-01-25', // Revolution Day / Police Day
  '2027-03-09', '2027-03-10', '2027-03-11', // Eid al-Fitr (approx.)
  '2027-04-25', // Sinai Liberation Day
  '2027-05-01', // Labour Day
  '2027-05-03', // Sham El-Nessim
  '2027-05-15', '2027-05-16', '2027-05-17', '2027-05-18', // Arafat + Eid al-Adha (approx.)
  '2027-06-06', // Islamic New Year (approx.)
  '2027-06-30', // June 30 Revolution
  '2027-07-23', // Revolution Day
  '2027-08-14', // Prophet's Birthday (approx.)
  '2027-10-06', // Armed Forces Day
];

let warnedHolidayCoverage = false;
/** Warn only; an expired built-in calendar must never stop collection. */
export function warnHolidayCoverage(nowMs: number): void {
  if (!warnedHolidayCoverage && businessYmd(nowMs) > '2027-10-06') {
    warnedHolidayCoverage = true;
    sanadLog.warn('jobs:dates', 'Built-in holiday coverage expired; verify owner holiday config', { through: '2027-10-06' });
  }
}

const DAY_MS = 86_400_000;

function nextYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Working hours between two instants: Cairo Fridays, Saturdays and holidays don't count. */
export function workingHoursBetween(fromMs: number, toMs: number, holidays: ReadonlySet<string>): number {
  if (!(toMs > fromMs)) return 0;
  let total = 0;
  let ymd = businessYmd(fromMs);
  for (let guard = 0; guard < 400; guard++) {
    const dayStart = businessStartOfDayMsForYmd(ymd);
    if (dayStart >= toMs) break;
    const next = nextYmd(ymd);
    const dayEnd = businessStartOfDayMsForYmd(next);
    const weekday = businessWeekday(dayStart + DAY_MS / 2);
    const off = weekday === 'friday' || weekday === 'saturday' || holidays.has(ymd);
    if (!off) total += Math.max(0, Math.min(toMs, dayEnd) - Math.max(fromMs, dayStart));
    ymd = next;
  }
  return total / 3_600_000;
}

export const FRESH_WORKING_HOURS = 72;
export const MAX_AGE_DAYS = 10;
/** An ad that names its last day to apply is open until that day (#161), however long ago it was printed; past this age nobody is trusted to have kept it. */
export const MAX_OPEN_DAYS = 45;

export interface Freshness {
  /** Posted < 72 working hours ago and ≤ 10 calendar days ago, judged on the oldest bound. */
  fresh: boolean;
  workingHours: number | null;
  calendarDays: number | null;
  /** Past its stated last day; without one, older than the 10-day maximum; or no defensible date. Never offered. */
  expired: boolean;
}

export function judgeFreshness(
  earliestMs: number | null,
  nowMs: number,
  holidays: ReadonlySet<string> = new Set(DEFAULT_EG_HOLIDAYS),
  /** The source's application deadline (review round 2, S2#11): once passed the job is expired at any age, and until then it is open (#161). */
  validThroughMs?: number | null,
): Freshness {
  if (earliestMs === null || !Number.isFinite(earliestMs)) {
    return { fresh: false, workingHours: null, calendarDays: null, expired: true };
  }
  const calendarDays = Math.max(0, (nowMs - earliestMs) / DAY_MS);
  const workingHours = workingHoursBetween(earliestMs, nowMs, holidays);
  const expired = typeof validThroughMs === 'number' ? validThroughMs <= nowMs || calendarDays > MAX_OPEN_DAYS : calendarDays > MAX_AGE_DAYS;
  return { fresh: !expired && workingHours < FRESH_WORKING_HOURS, workingHours, calendarDays, expired };
}

/**
 * A vacancy's date is the OLDEST among its postings, so a repost never makes a job look newer.
 * Postings without a defensible date are ignored unless none has one.
 */
export function vacancyEarliestMs(postings: readonly { earliestMs: number | null }[]): number | null {
  const known = postings.map((p) => p.earliestMs).filter((x): x is number => x !== null && Number.isFinite(x));
  return known.length ? Math.min(...known) : null;
}
