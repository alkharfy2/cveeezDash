/**
 * B9 — supply report (PLAN.md v1.4 B9 + seat rule). Rebuilt from `sanad_vacancies` on every read
 * (a bounded query over the last 10 days — never an increment-only counter that can drift).
 *
 * Only ELIGIBLE vacancies count (a current member is email_auto / email_needs_approval / kit — not drop or
 * hold), each vacancy at most once per channel group (review G7, P11). Seats follow each track's guarantee
 * (DECISIONS #32): engineers need email jobs, accountants email OR kit jobs.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_EG_HOLIDAYS, judgeFreshness, MAX_AGE_DAYS } from './dates';
import { SANAD_ROLES, type SanadRoleId } from './roles';

export interface SupplyBucket {
  /** Eligible vacancies seen in the window. */
  vacancies: number;
  /** Eligible and fresh (< 72 working hours on the oldest posting date). */
  fresh: number;
  freshEmail: number;
  freshKit: number;
  /** Fresh vacancies with email OR kit, each counted once. */
  freshAny: number;
}

export interface SupplyReport {
  generatedAtMs: number;
  windowDays: number;
  /** Every vacancy record in the window, eligible or not. */
  totalVacancies: number;
  /** Shown but never allocated (unresolved employer, unknown role/place, conflicting evidence). */
  ambiguous: number;
  /** Not eligible: every current posting was dropped or held. */
  ineligible: number;
  byTrack: Record<string, SupplyBucket>;
  byRole: Record<string, SupplyBucket>;
  byMetro: Record<string, SupplyBucket>;
  bySeniority: Record<string, SupplyBucket>;
  /**
   * Seat rule per track: fresh guarantee-qualifying vacancies per working day ≈ fresh ÷ 3 (the fresh
   * window is 72 working hours ≈ 3 working days). Each subscriber needs 3/day and each vacancy serves ≤ 3,
   * so seats ≈ qualifying vacancies per day.
   */
  seats: Record<'accounting' | 'engineering', { freshPerWorkingDay: number; guaranteePerWorkingDay: number; seats: number }>;
  searches: { complete: number; failed: number; requests: number };
}

const bucket = (): SupplyBucket => ({ vacancies: 0, fresh: 0, freshEmail: 0, freshKit: 0, freshAny: 0 });
const r1 = (x: number) => Math.round(x * 10) / 10;

export async function buildSupplyReport(db: Firestore, nowMs: number, limit = 3000): Promise<SupplyReport> {
  const since = nowMs - MAX_AGE_DAYS * 86_400_000;
  const snap = await db.collection('sanad_vacancies').where('lastSeenMs', '>=', since).limit(limit).get();
  const holidays = new Set(DEFAULT_EG_HOLIDAYS);
  const r: SupplyReport = {
    generatedAtMs: nowMs, windowDays: MAX_AGE_DAYS, totalVacancies: 0, ambiguous: 0, ineligible: 0,
    byTrack: {}, byRole: {}, byMetro: {}, bySeniority: {},
    seats: {
      accounting: { freshPerWorkingDay: 0, guaranteePerWorkingDay: 0, seats: 0 },
      engineering: { freshPerWorkingDay: 0, guaranteePerWorkingDay: 0, seats: 0 },
    },
    searches: { complete: 0, failed: 0, requests: 0 },
  };
  const add = (map: Record<string, SupplyBucket>, key: string, fresh: boolean, email: boolean, kit: boolean) => {
    const b = (map[key] ??= bucket());
    b.vacancies++;
    if (!fresh) return;
    b.fresh++;
    if (email) b.freshEmail++;
    if (kit) b.freshKit++;
    if (email || kit) b.freshAny++;
  };
  for (const d of snap.docs) {
    const v = d.data();
    r.totalVacancies++;
    if (v.ambiguousIdentity) { r.ambiguous++; continue; } // never allocated → not supply
    if (!v.eligible) { r.ineligible++; continue; }
    if (!v.roleId || (v.metro == null && v.governorate == null)) continue;
    const fresh = judgeFreshness(typeof v.earliestMs === 'number' ? v.earliestMs : null, nowMs, holidays).fresh;
    const email = Boolean(v.eligibleEmail);
    const kit = Boolean(v.eligibleKit);
    const track = SANAD_ROLES[v.roleId as SanadRoleId]?.track ?? 'other';
    add(r.byTrack, track, fresh, email, kit);
    add(r.byRole, v.roleId, fresh, email, kit);
    add(r.byMetro, v.metro ?? v.governorate ?? 'unknown', fresh, email, kit);
    add(r.bySeniority, v.seniority ?? 'unspecified', fresh, email, kit);
  }
  for (const track of ['accounting', 'engineering'] as const) {
    const b = r.byTrack[track] ?? bucket();
    const guarantee = (track === 'engineering' ? b.freshEmail : b.freshAny) / 3;
    r.seats[track] = { freshPerWorkingDay: r1(b.fresh / 3), guaranteePerWorkingDay: r1(guarantee), seats: Math.floor(guarantee) };
  }
  const searches = await db.collection('sanad_searches').where('updatedAt', '>=', new Date(since)).limit(1000).get();
  for (const d of searches.docs) {
    const s = d.data();
    if (s.state === 'complete' || s.state === 'partial') r.searches.complete++;
    if (s.state === 'failed') r.searches.failed++;
    r.searches.requests += typeof s.requests === 'number' ? s.requests : 0;
  }
  return r;
}
