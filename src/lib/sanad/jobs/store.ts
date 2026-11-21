/**
 * B3 + B5 — the shared job pool in Firestore (PLAN.md v1.4; hardened after code review B1).
 *
 *   sanad_postings/{id}           one per (source, sourceJobId) — the latest judged version
 *   sanad_employers/{id}          canonical employers: names, WEBSITE domains (authority), apply domains (identity only)
 *   sanad_employer_alias/{key}    `d:<website domain>` / `n:<name key>` / `a:<apply domain>` → employer id
 *   sanad_vacancy_rounds/{base}   current recruitment round of (employer, role, place, title seniority)
 *   sanad_vacancies/{base_round}  canonical vacancy; `members` = each posting's CURRENT contribution
 *   sanad_searches/{key}          search cache with a fenced lease (complete / partial / failed)
 *
 * Rules:
 *  • Identity never comes from guessing. A website domain or a name links postings; an apply-email domain
 *    is used for identity only when the post has neither (Telegram), and NEVER as authority — an agency's
 *    inbox must not become the employer's domain (reviews G2, P8). Name and domain disagreeing → ambiguous.
 *  • A posting is re-judged on its FIRST observed date every time (P6); an older observation never
 *    overwrites a newer one; a stale search lease can't write at all (P7).
 *  • A vacancy's channels, dates and eligibility are recomputed from its members' current versions, and a
 *    posting that moves (corrected place, new round) is detached from its old vacancy (P10, P13).
 *  • 30 days with no sighting closes a recruitment round; a new posting then opens a new vacancy (P12).
 */
import { createHash } from 'node:crypto';
import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { domainOf, domainWithin, FREE_MAIL_DOMAINS, PUBLISHER_DOMAINS, type JobDisposition } from './checks';
import { judgePosting, type JudgedPosting, type MxVerdict, type NormalizedPosting } from './normalize';
import { normalizeKeyText } from './fingerprint';

export const COL = {
  postings: 'sanad_postings',
  employers: 'sanad_employers',
  alias: 'sanad_employer_alias',
  rounds: 'sanad_vacancy_rounds',
  vacancies: 'sanad_vacancies',
  searches: 'sanad_searches',
} as const;

/** No sighting for this long closes a recruitment round (P12). */
export const ROUND_GAP_MS = 30 * 86_400_000;

const h = (s: string, n = 24) => createHash('sha256').update(s).digest('hex').slice(0, n);
const aliasRef = (db: Firestore, key: string) => db.doc(`${COL.alias}/${encodeURIComponent(key)}`);

export const postingDocId = (source: string, sourceJobId: string) => `${source}__${h(sourceJobId)}`;

export class StaleLeaseError extends Error {
  constructor() { super('stale search lease'); }
}

// ── Employers ────────────────────────────────────────────────────────────────

export interface IdentityEvidence {
  nameKey: string | null;
  /** From the employer's own website — the only domains that count as the employer's (authority). */
  websiteDomains: string[];
  /** A corporate apply-email domain — identity for name-less posts only. */
  applyDomain: string | null;
}

export function identityEvidence(p: NormalizedPosting): IdentityEvidence {
  const email = p.recipient.applyEmail;
  let applyDomain: string | null = null;
  if (email) {
    const d = domainOf(email);
    if (![...FREE_MAIL_DOMAINS, ...PUBLISHER_DOMAINS].some((b) => domainWithin(d, b))) applyDomain = d;
  }
  return {
    nameKey: p.employerNameKey,
    websiteDomains: p.employerDomain ? [p.employerDomain.replace(/^www\./, '')] : [],
    applyDomain,
  };
}

export interface EmployerResolution {
  employerId: string | null;
  provisional: boolean;
  /** Evidence conflicted — the posting may be shown but never allocated. */
  ambiguous: boolean;
}

export async function resolveEmployer(db: Firestore, ev: IdentityEvidence): Promise<EmployerResolution> {
  const { nameKey, websiteDomains } = ev;
  const useApply = !nameKey && websiteDomains.length === 0 && ev.applyDomain ? ev.applyDomain : null;
  if (!nameKey && websiteDomains.length === 0 && !useApply) return { employerId: null, provisional: true, ambiguous: true };

  return db.runTransaction(async (tx) => {
    const dRefs = websiteDomains.map((d) => aliasRef(db, `d:${d}`));
    const nRef = nameKey ? aliasRef(db, `n:${nameKey}`) : null;
    const aRef = useApply ? aliasRef(db, `a:${useApply}`) : null;
    const dSnaps = await Promise.all(dRefs.map((r) => tx.get(r)));
    const nSnap = nRef ? await tx.get(nRef) : null;
    const aSnap = aRef ? await tx.get(aRef) : null;

    const domainHits = new Set(dSnaps.filter((s) => s.exists).map((s) => s.data()!.employerId as string));
    const nameHit = nSnap?.exists ? (nSnap.data()!.employerId as string) : null;
    const applyHit = aSnap?.exists ? (aSnap.data()!.employerId as string) : null;
    if (domainHits.size > 1) return { employerId: null, provisional: false, ambiguous: true };

    let employerId: string | null = null;
    let repointName = false;
    let absorb: string | null = null;
    if (domainHits.size === 1) {
      employerId = [...domainHits][0];
      if (nameHit && nameHit !== employerId) {
        const other = await tx.get(db.doc(`${COL.employers}/${nameHit}`));
        const otherDomains: string[] = other.exists ? (other.data()!.domains ?? []) : [];
        // The name belongs to an employer with its OWN website → two real companies disagree (P8).
        if (otherDomains.length > 0) return { employerId: null, provisional: false, ambiguous: true };
        // The name was only a provisional record → fold it into the domain employer (G9).
        repointName = true;
        absorb = nameHit;
      }
    } else if (nameHit) {
      const emp = await tx.get(db.doc(`${COL.employers}/${nameHit}`));
      const empDomains: string[] = emp.exists ? (emp.data()!.domains ?? []) : [];
      // Same name, different website → a namesake, never merged by name.
      if (websiteDomains.length > 0 && empDomains.length > 0) return { employerId: null, provisional: false, ambiguous: true };
      employerId = nameHit;
    } else if (applyHit) {
      employerId = applyHit;
    }

    const now = new Date();
    const ref = (id: string) => db.doc(`${COL.employers}/${id}`);
    if (!employerId) {
      employerId = h(`${websiteDomains[0] ?? ''}|${nameKey ?? ''}|${useApply ?? ''}|${now.getTime()}|${Math.random()}`, 20);
      tx.set(ref(employerId), {
        names: nameKey ? [nameKey] : [], domains: websiteDomains, applyDomains: useApply ? [useApply] : [],
        provisional: websiteDomains.length === 0, createdAt: now, updatedAt: now,
      });
    } else {
      tx.set(ref(employerId), {
        ...(nameKey ? { names: FieldValue.arrayUnion(nameKey) } : {}),
        ...(websiteDomains.length ? { domains: FieldValue.arrayUnion(...websiteDomains), provisional: false } : {}),
        ...(useApply ? { applyDomains: FieldValue.arrayUnion(useApply) } : {}),
        updatedAt: now,
      }, { merge: true });
    }
    dSnaps.forEach((s, i) => { if (!s.exists) tx.set(dRefs[i], { employerId, at: now }); });
    if (nRef && (!nameHit || repointName)) tx.set(nRef, { employerId, at: now });
    if (aRef && !applyHit) tx.set(aRef, { employerId, at: now });
    if (absorb) tx.set(ref(absorb), { mergedInto: employerId, updatedAt: now }, { merge: true });
    return { employerId, provisional: websiteDomains.length === 0, ambiguous: false };
  });
}

// ── Vacancies ────────────────────────────────────────────────────────────────

export interface VacancyMember {
  disposition: JobDisposition;
  channel: 'email' | 'site' | null;
  earliestMs: number | null;
  lastSeenMs: number;
  ambiguous: boolean;
}

const ELIGIBLE: readonly JobDisposition[] = ['email_auto', 'email_needs_approval', 'kit'];

/** Every aggregate is derived from the members' CURRENT versions — nothing is unioned forever (P10). */
export function aggregateMembers(members: Record<string, VacancyMember>) {
  const list = Object.values(members);
  const dates = list.map((m) => m.earliestMs).filter((x): x is number => typeof x === 'number');
  const live = list.filter((m) => ELIGIBLE.includes(m.disposition));
  return {
    memberCount: list.length,
    earliestMs: dates.length ? Math.min(...dates) : null,
    // An emptied vacancy keeps its last sighting (it is simply ineligible, not unknown).
    ...(list.length ? { lastSeenMs: Math.max(...list.map((m) => m.lastSeenMs)) } : {}),
    dispositions: [...new Set(list.map((m) => m.disposition))],
    eligible: live.length > 0,
    eligibleEmail: live.some((m) => m.channel === 'email'),
    eligibleKit: live.some((m) => m.channel === 'site'),
    ambiguousIdentity: list.some((m) => m.ambiguous),
  };
}

export interface UpsertResult {
  postingId: string;
  vacancyId: string | null;
  employerId: string | null;
  ambiguousIdentity: boolean;
  isNewPosting: boolean;
  skipped?: 'older_observation';
  judged: JudgedPosting;
}

export interface UpsertOptions {
  nowMs: number;
  mx?: Readonly<Record<string, MxVerdict>>;
  /** When collected under a search lease: the write is refused unless that lease is still ours (P7). */
  fence?: { key: string; fence: number };
}

/**
 * Store one posting and attach it to its vacancy. The posting is (re-)judged INSIDE the transaction on
 * its first observed interval, so a re-observation never looks younger than it is (P6).
 */
export async function upsertPosting(db: Firestore, posting: NormalizedPosting, opts: UpsertOptions): Promise<UpsertResult> {
  const postingId = postingDocId(posting.source, posting.sourceJobId);
  const emp = await resolveEmployer(db, identityEvidence(posting));
  const roleKey = posting.roleId ?? `t:${h(normalizeKeyText(posting.title), 12)}`;
  const placeKey = posting.place.conflict ? 'conflict'
    : posting.place.governorate ?? posting.place.metro ?? (posting.place.nonEgypt ? 'non_eg' : 'unknown');
  const ambiguous = emp.ambiguous || !emp.employerId || !posting.roleId || placeKey === 'unknown' || placeKey === 'conflict';
  const base = emp.employerId ? h(`${emp.employerId}|${roleKey}|${placeKey}|${posting.titleSeniority}`, 28) : null;

  return db.runTransaction(async (tx: Transaction) => {
    // ── reads (all before any write) ──
    if (opts.fence) {
      const s = await tx.get(db.doc(`${COL.searches}/${opts.fence.key}`));
      if (!s.exists || s.data()!.state !== 'leased' || s.data()!.fence !== opts.fence.fence) throw new StaleLeaseError();
    }
    const pref = db.doc(`${COL.postings}/${postingId}`);
    const ps = await tx.get(pref);
    const prior = ps.exists ? ps.data()! : null;

    // Never re-anchor: the first observation's interval decides freshness forever.
    const interval = prior ? (typeof prior.earliestMs === 'number' ? { earliestMs: prior.earliestMs, latestMs: prior.latestMs ?? prior.earliestMs } : null) : posting.interval;
    const fixed: NormalizedPosting = { ...posting, interval, ageLabel: prior ? prior.ageLabel ?? null : posting.ageLabel };
    const judged = judgePosting(fixed, { nowMs: opts.nowMs, mx: opts.mx });

    if (prior && typeof prior.lastSeenMs === 'number' && prior.lastSeenMs > opts.nowMs) {
      return { postingId, vacancyId: prior.vacancyId ?? null, employerId: prior.employerId ?? null, ambiguousIdentity: Boolean(prior.ambiguousIdentity), isNewPosting: false, skipped: 'older_observation' as const, judged };
    }

    let vacancyId: string | null = null;
    let roundRef: DocumentReference | null = null;
    let round = 0;
    if (base) {
      if (prior?.vacancyBase === base && prior.vacancyId) {
        vacancyId = prior.vacancyId; // a posting stays in the round it joined
      } else {
        roundRef = db.doc(`${COL.rounds}/${base}`);
        const rs = await tx.get(roundRef);
        const r = rs.exists ? rs.data()! : null;
        round = !r ? 1 : (typeof r.lastSeenMs === 'number' && opts.nowMs - r.lastSeenMs > ROUND_GAP_MS ? (r.round ?? 1) + 1 : (r.round ?? 1));
        vacancyId = `${base}_${round}`;
      }
    }
    const vref = vacancyId ? db.doc(`${COL.vacancies}/${vacancyId}`) : null;
    const vs = vref ? await tx.get(vref) : null;
    const oldVacancyId: string | null = prior?.vacancyId && prior.vacancyId !== vacancyId ? prior.vacancyId : null;
    const oldRef = oldVacancyId ? db.doc(`${COL.vacancies}/${oldVacancyId}`) : null;
    const os = oldRef ? await tx.get(oldRef) : null;

    // ── writes ──
    const now = new Date(opts.nowMs);
    const p = judged.posting;
    tx.set(pref, {
      source: p.source, sourceJobId: p.sourceJobId, title: p.title, roleId: p.roleId, track: p.track, seniority: p.seniority,
      titleSeniority: p.titleSeniority, governorate: p.place.governorate, metro: p.place.metro, nonEgypt: p.place.nonEgypt,
      placeConflict: p.place.conflict, employerName: p.employerName, employerNameKey: p.employerNameKey,
      employerId: emp.employerId, confidential: p.confidential, publisher: p.publisher, applyUrl: p.applyUrl,
      applyEmail: p.recipient.applyEmail, applyContext: p.applyContext, deobfuscated: p.deobfuscated,
      sameDomainJobPage: p.sameDomainJobPage, flags: p.flags,
      disposition: judged.check.disposition, channel: judged.check.channel, reasons: judged.check.reasons,
      ageLabel: fixed.ageLabel, observedAtMs: prior ? prior.observedAtMs : p.observedAtMs,
      earliestMs: interval?.earliestMs ?? null, latestMs: interval?.latestMs ?? null,
      lastSeenMs: opts.nowMs, vacancyId, vacancyBase: base, ambiguousIdentity: ambiguous,
      ...(prior ? {} : { createdAt: now }), updatedAt: now,
    });

    if (vref && vs) {
      const v = vs.exists ? vs.data()! : null;
      const members: Record<string, VacancyMember> = { ...(v?.members ?? {}) };
      members[postingId] = {
        disposition: judged.check.disposition, channel: judged.check.channel,
        earliestMs: interval?.earliestMs ?? null, lastSeenMs: opts.nowMs, ambiguous,
      };
      tx.set(vref, {
        employerId: emp.employerId, roleId: p.roleId, track: p.track, title: v?.title ?? p.title,
        governorate: p.place.governorate, metro: p.place.metro, titleSeniority: p.titleSeniority,
        seniority: v?.seniority && v.seniority !== 'unspecified' ? v.seniority : p.seniority,
        publishers: [...new Set([...((v?.publishers as string[] | undefined) ?? []), ...(p.publisher ? [p.publisher] : [])])],
        members, ...aggregateMembers(members), base, round: v?.round ?? round,
        ...(vs.exists ? {} : { createdAt: now }), updatedAt: now,
      }, { merge: false });
      if (roundRef) tx.set(roundRef, { round, lastSeenMs: opts.nowMs, vacancyId, updatedAt: now });
      else if (base) tx.set(db.doc(`${COL.rounds}/${base}`), { lastSeenMs: opts.nowMs, updatedAt: now }, { merge: true });
    }
    if (oldRef && os?.exists) {
      const members: Record<string, VacancyMember> = { ...(os.data()!.members ?? {}) };
      delete members[postingId];
      tx.update(oldRef, { members, ...aggregateMembers(members), updatedAt: now });
    }
    return { postingId, vacancyId, employerId: emp.employerId, ambiguousIdentity: ambiguous, isNewPosting: !prior, judged };
  });
}

// ── B3 search cache with a fenced lease ──────────────────────────────────────

export type SearchState = 'leased' | 'complete' | 'partial' | 'failed';

export interface SearchClaim {
  status: 'cached' | 'busy' | 'leased';
  fence?: number;
  postingIds?: string[];
}

export const searchKey = (roleId: string, cityId: string, window: string, ymd: string) => `${roleId}__${cityId}__${window}__${ymd}`;

/** Claim a search for this Cairo day. A complete entry is reused (the owner's "never pay twice"). */
export async function claimSearch(db: Firestore, key: string, owner: string, nowMs: number, leaseMs = 120_000): Promise<SearchClaim> {
  const ref = db.doc(`${COL.searches}/${key}`);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const d = s.exists ? s.data()! : null;
    if (d?.state === 'complete') return { status: 'cached', postingIds: d.postingIds ?? [] };
    if (d?.state === 'leased' && typeof d.leaseUntilMs === 'number' && d.leaseUntilMs > nowMs) return { status: 'busy' };
    const fence = (typeof d?.fence === 'number' ? d.fence : 0) + 1;
    tx.set(ref, { state: 'leased', fence, leaseOwner: owner, leaseUntilMs: nowMs + leaseMs, updatedAt: new Date(nowMs) }, { merge: true });
    return { status: 'leased', fence };
  });
}

/** Finish a claimed search. Ignored if another worker has since taken the lease (fencing). */
export async function finishSearch(
  db: Firestore, key: string, fence: number,
  result: { state: Exclude<SearchState, 'leased'>; postingIds: string[]; requests: number; error?: string | null; nowMs: number },
): Promise<boolean> {
  const ref = db.doc(`${COL.searches}/${key}`);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || s.data()!.fence !== fence || s.data()!.state !== 'leased') return false;
    tx.set(ref, {
      state: result.state, postingIds: result.postingIds, requests: FieldValue.increment(result.requests),
      error: result.error ?? null, leaseUntilMs: null, finishedAt: new Date(result.nowMs), updatedAt: new Date(result.nowMs),
    }, { merge: true });
    return true;
  });
}
