/**
 * B9 — supply report (PLAN.md v1.4 B9 + seat rule). Rebuilt from `sanad_vacancies` on every read
 * (a bounded query over the last 10 days — never an increment-only counter that can drift).
 *
 * Only ELIGIBLE vacancies count (a current member is email_auto / email_needs_approval / kit — not drop or
 * hold), each vacancy at most once per channel group (review G7, P11). Seats follow each track's guarantee
 * (DECISIONS #32): engineers need email jobs, accountants email OR kit jobs.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { judgeFreshness, MAX_AGE_DAYS, warnHolidayCoverage } from './dates';
import { readSanadHolidays } from '../alloc/config';
import { SANAD_ROLES, type SanadRoleId, type SanadTrack } from './roles';
import { SANAD_TRACK_IDS } from '../tracks';
import { effectiveRoleId } from '../match/job';
import { roleSpecializations } from './specializations';
import { guaranteeTypeFor } from '../plans/types';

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
  seats: Record<SanadTrack, { freshPerWorkingDay: number; guaranteePerWorkingDay: number; seats: number }>;
  searches: { complete: number; failed: number; requests: number };
}

const bucket = (): SupplyBucket => ({ vacancies: 0, fresh: 0, freshEmail: 0, freshKit: 0, freshAny: 0 });
const r1 = (x: number) => Math.round(x * 10) / 10;

export async function buildSupplyReport(db: Firestore, nowMs: number, limit = 3000): Promise<SupplyReport> {
  const holidays = await readSanadHolidays(db);
  warnHolidayCoverage(nowMs);
  const since = nowMs - MAX_AGE_DAYS * 86_400_000;
  const snap = await db.collection('sanad_vacancies').where('lastSeenMs', '>=', since).limit(limit).get();
  const r: SupplyReport = {
    generatedAtMs: nowMs, windowDays: MAX_AGE_DAYS, totalVacancies: 0, ambiguous: 0, ineligible: 0,
    byTrack: {}, byRole: {}, byMetro: {}, bySeniority: {},
    seats: Object.fromEntries(SANAD_TRACK_IDS.map(track => [track, { freshPerWorkingDay: 0, guaranteePerWorkingDay: 0, seats: 0 }])) as SupplyReport['seats'],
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
  // Employers folded into another (B2-G9/Q2): their older vacancies count under the canonical employer.
  const merged = new Map<string, string>();
  const absorbed = await db.collection('sanad_employers').where('mergedInto', '!=', null).limit(5000).get();
  for (const e of absorbed.docs) merged.set(e.id, e.data().mergedInto as string);
  const canonical = (id: string) => { let x = id; for (let i = 0; i < 5 && merged.has(x); i++) x = merged.get(x)!; return x; };

  // Every vacancy record is one supply unit — the store already keeps recruitment rounds apart, and the
  // report never re-merges them (B3-R2). The only folding: a record under an ABSORBED employer joins the
  // nearest record of the CANONICAL employer itself (never another absorbed record — B4-R2) with the same
  // role/place/seniority whose round was created within 30 days of its own. Rounds of one employer are
  // created more than 30 days apart, so two real rounds can't both match.
  type Unit = { key: string; roleId: string; metro: string | null; governorate: string | null; seniority: string; earliestMs: number | null; firstMs: number; email: boolean; kit: boolean };
  const units: Unit[] = [];
  const strays: Unit[] = [];
  const WINDOW = 30 * 86_400_000;
  for (const d of snap.docs) {
    const v = d.data();
    if (v.synthetic === true) continue;
    r.totalVacancies++;
    if (v.ambiguousIdentity) { r.ambiguous++; continue; } // never allocated → not supply
    if (!v.eligible) { r.ineligible++; continue; }
    // The role matching uses (title re-classified with today's rules), so supply counts what can be allocated.
    const roleId = effectiveRoleId(v);
    if (!roleId || (v.metro == null && v.governorate == null)) continue;
    const owner = String(v.employerId);
    const earliest = typeof v.earliestMs === 'number' ? v.earliestMs : null;
    // Round start = when the vacancy record was created (not the publication date, which can be older).
    const created = v.createdAt?.toMillis?.() ?? v.lastSeenMs;
    const unit: Unit = {
      // A German and a French call-center vacancy of one employer are two units of supply (#115).
      key: `${canonical(owner)}|${roleId}|${v.governorate ?? v.metro}|${v.titleSeniority ?? 'any'}|${roleSpecializations(String(v.title ?? ''), roleId).join(',')}`,
      roleId, metro: v.metro ?? null, governorate: v.governorate ?? null, seniority: v.seniority ?? 'unspecified',
      earliestMs: earliest, firstMs: created, email: Boolean(v.eligibleEmail), kit: Boolean(v.eligibleKit),
    };
    (merged.has(owner) ? strays : units).push(unit);
  }
  const targets = [...units]; // canonical-employer records only
  for (const s of strays) {
    const candidates = targets.filter((u) => u.key === s.key && Math.abs(u.firstMs - s.firstMs) < WINDOW);
    const twin = candidates.sort((a, b) => Math.abs(a.firstMs - s.firstMs) - Math.abs(b.firstMs - s.firstMs))[0];
    if (!twin) { units.push(s); continue; }
    const dates = [twin.earliestMs, s.earliestMs].filter((x): x is number => x !== null);
    twin.earliestMs = dates.length ? Math.min(...dates) : null;
    twin.email ||= s.email;
    twin.kit ||= s.kit;
  }
  for (const v of units) {
    const fresh = judgeFreshness(v.earliestMs, nowMs, holidays).fresh;
    const email = v.email;
    const kit = v.kit;
    const track = SANAD_ROLES[v.roleId as SanadRoleId]?.track ?? 'other';
    add(r.byTrack, track, fresh, email, kit);
    add(r.byRole, v.roleId, fresh, email, kit);
    add(r.byMetro, v.metro ?? v.governorate ?? 'unknown', fresh, email, kit);
    add(r.bySeniority, v.seniority ?? 'unspecified', fresh, email, kit);
  }
  for (const track of SANAD_TRACK_IDS) {
    const b = r.byTrack[track] ?? bucket();
    // The guarantee counts email sends for engineering and any kit or send for the other tracks.
    const guarantee = (guaranteeTypeFor(track) === 'email_sends' ? b.freshEmail : b.freshAny) / 3;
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
