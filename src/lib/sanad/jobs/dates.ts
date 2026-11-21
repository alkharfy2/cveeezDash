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

// Normalised spellings (ة→ه, أ→ا, Arabic-Indic digits → Latin). Duals first: «يومين» = 2 days.
const UNIT_WORDS: { re: RegExp; unit: AgeUnit; dual?: true }[] = [
  { re: /دقيقتين/, unit: 'minute', dual: true },
  { re: /ساعتين/, unit: 'hour', dual: true },
  { re: /يومين/, unit: 'day', dual: true },
  { re: /اسبوعين/, unit: 'week', dual: true },
  { re: /شهرين/, unit: 'month', dual: true },
  { re: /دقيقه|دقايق|دقائق|minutes?|mins?\b/, unit: 'minute' },
  { re: /ساعه|ساعات|hours?|hrs?\b/, unit: 'hour' },
  { re: /يوم|ايام|days?\b/, unit: 'day' },
  { re: /اسبوع|اسابيع|weeks?\b/, unit: 'week' },
  { re: /شهر|شهور|اشهر|months?\b/, unit: 'month' },
];

/** Parses «قبل يومين», «قبل ٤ أيام», «قبل ٢٨ دقيقة», "2 days ago", "30+ days ago". Null when unsure. */
export function parseRelativeAge(label: string | null | undefined): RelativeAge | null {
  if (!label) return null;
  const t = normalizeText(String(label));
  if (!/قبل|منذ|ago/.test(t)) return null;
  const unitHit = UNIT_WORDS.find((u) => u.re.test(t));
  if (!unitHit) return null;
  const num = t.match(/(\d{1,4})\s*(\+)?/);
  let n: number;
  if (unitHit.dual) n = 2;
  else if (num) n = Number(num[1]);
  else n = 1; // «قبل يوم», «قبل ساعة», "a day ago"
  if (!Number.isFinite(n) || n < 0) return null;
  return { n, unit: unitHit.unit, openEnded: Boolean(num?.[2]) || /\+/.test(t) };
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

export interface Freshness {
  /** Posted < 72 working hours ago and ≤ 10 calendar days ago, judged on the oldest bound. */
  fresh: boolean;
  workingHours: number | null;
  calendarDays: number | null;
  /** Older than the 10-day maximum, or no defensible date — never offered as fresh. */
  expired: boolean;
}

export function judgeFreshness(
  earliestMs: number | null,
  nowMs: number,
  holidays: ReadonlySet<string> = new Set(DEFAULT_EG_HOLIDAYS),
): Freshness {
  if (earliestMs === null || !Number.isFinite(earliestMs)) {
    return { fresh: false, workingHours: null, calendarDays: null, expired: true };
  }
  const calendarDays = Math.max(0, (nowMs - earliestMs) / DAY_MS);
  const workingHours = workingHoursBetween(earliestMs, nowMs, holidays);
  const expired = calendarDays > MAX_AGE_DAYS;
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
