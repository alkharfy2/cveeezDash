/**
 * B3 + B5 — the shared job pool in Firestore (PLAN.md v1.4).
 *
 *   sanad_postings/{id}          one per (source, sourceJobId)
 *   sanad_employers/{id}         canonical employers (W5) — names + domains, provisional until a domain
 *   sanad_employer_alias/{key}   `d:<domain>` / `n:<nameKey>` → employer id (the alias index)
 *   sanad_vacancies/{id}         canonical vacancy = employer + role + place; postings merge into it
 *   sanad_searches/{key}         search cache with a fenced lease (complete / partial / failed)
 *
 * Identity rules (B5): pairs are linked only on code-verifiable evidence (a shared domain, or the
 * same normalised name with no conflicting domain) — never guessed. A posting whose employer can't be
 * resolved, or whose evidence conflicts, is stored but marked `ambiguousIdentity`: it may be shown,
 * never allocated. Different places never merge.
 */
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { domainOf, domainWithin, FREE_MAIL_DOMAINS, PUBLISHER_DOMAINS, type JobDisposition } from './checks';
import type { JudgedPosting } from './normalize';
import { normalizeKeyText } from './fingerprint';

export const COL = {
  postings: 'sanad_postings',
  employers: 'sanad_employers',
  alias: 'sanad_employer_alias',
  vacancies: 'sanad_vacancies',
  searches: 'sanad_searches',
} as const;

const h = (s: string, n = 24) => createHash('sha256').update(s).digest('hex').slice(0, n);

export const postingDocId = (source: string, sourceJobId: string) => `${source}__${h(sourceJobId)}`;

/** Corporate domains a posting carries: the employer site and a non-free, non-publisher apply domain. */
export function postingDomains(j: JudgedPosting): string[] {
  const out = new Set<string>();
  if (j.posting.employerDomain) out.add(j.posting.employerDomain.replace(/^www\./, ''));
  const email = j.posting.recipient.applyEmail;
  if (email) {
    const d = domainOf(email);
    const ok = ![...FREE_MAIL_DOMAINS, ...PUBLISHER_DOMAINS].some((b) => domainWithin(d, b));
    if (ok) out.add(d);
  }
  return [...out];
}

export interface EmployerResolution {
  employerId: string | null;
  provisional: boolean;
  /** Evidence conflicted (two domains → two employers, or a name owned by another domain). */
  ambiguous: boolean;
}

/**
 * Resolve (or create) the canonical employer inside a transaction. Domain evidence wins; a name is
 * used only when no domain contradicts it.
 */
export async function resolveEmployer(db: Firestore, nameKey: string | null, domains: readonly string[]): Promise<EmployerResolution> {
  if (!nameKey && domains.length === 0) return { employerId: null, provisional: true, ambiguous: true };
  return db.runTransaction(async (tx) => {
    const domainRefs = domains.map((d) => db.doc(`${COL.alias}/${encodeURIComponent(`d:${d}`)}`));
    const nameRef = nameKey ? db.doc(`${COL.alias}/${encodeURIComponent(`n:${nameKey}`)}`) : null;
    const snaps = await Promise.all([...domainRefs, ...(nameRef ? [nameRef] : [])].map((r) => tx.get(r)));
    const domainHits = new Set(snaps.slice(0, domainRefs.length).filter((s) => s.exists).map((s) => s.data()!.employerId as string));
    const nameHit = nameRef && snaps[snaps.length - 1].exists ? (snaps[snaps.length - 1].data()!.employerId as string) : null;

    if (domainHits.size > 1) return { employerId: null, provisional: false, ambiguous: true };
    let employerId: string | null = domainHits.size === 1 ? [...domainHits][0] : null;
    let ambiguous = false;

    if (!employerId && nameHit) {
      // Same name: reuse it only if that employer has no domain, or this posting brings none.
      const emp = await tx.get(db.doc(`${COL.employers}/${nameHit}`));
      const empDomains: string[] = emp.exists ? (emp.data()!.domains ?? []) : [];
      if (domains.length === 0 || empDomains.length === 0) employerId = nameHit;
      else ambiguous = true; // a namesake with a different domain — never merged by name
    }

    const now = new Date();
    if (!employerId) {
      employerId = h(`${domains[0] ?? ''}|${nameKey ?? ''}|${now.getTime()}|${Math.random()}`, 20);
      tx.set(db.doc(`${COL.employers}/${employerId}`), {
        names: nameKey ? [nameKey] : [], domains: [...domains], provisional: domains.length === 0, createdAt: now, updatedAt: now,
      });
    } else {
      tx.set(db.doc(`${COL.employers}/${employerId}`), {
        ...(nameKey ? { names: FieldValue.arrayUnion(nameKey) } : {}),
        ...(domains.length ? { domains: FieldValue.arrayUnion(...domains), provisional: false } : {}),
        updatedAt: now,
      }, { merge: true });
    }
    // Alias index: every domain → this employer (unclaimed only); the name only if unclaimed.
    snaps.slice(0, domainRefs.length).forEach((s, i) => { if (!s.exists) tx.set(domainRefs[i], { employerId, at: now }); });
    if (nameRef && !nameHit && !ambiguous) tx.set(nameRef, { employerId, at: now });
    return { employerId, provisional: domains.length === 0, ambiguous };
  });
}

export function vacancyDocId(employerId: string, roleKey: string, placeKey: string): string {
  return h(`${employerId}|${roleKey}|${placeKey}`, 28);
}

export interface UpsertResult {
  postingId: string;
  vacancyId: string | null;
  employerId: string | null;
  ambiguousIdentity: boolean;
  isNewPosting: boolean;
}

/**
 * Store one judged posting and merge it into its canonical vacancy. Idempotent: re-observing the same
 * posting updates `lastSeenMs` but never re-anchors its age (B4) — the first observation's interval stays.
 */
export async function upsertJudgedPosting(db: Firestore, j: JudgedPosting, nowMs: number): Promise<UpsertResult> {
  const p = j.posting;
  const postingId = postingDocId(p.source, p.sourceJobId);
  const domains = postingDomains(j);
  const emp = await resolveEmployer(db, p.employerNameKey, domains);
  const roleKey = p.roleId ?? `t:${h(normalizeKeyText(p.title), 12)}`;
  const placeKey = p.place.governorate ?? p.place.metro ?? (p.place.nonEgypt ? 'non_eg' : 'unknown');
  const ambiguousIdentity = emp.ambiguous || !emp.employerId || !p.roleId || placeKey === 'unknown';
  const vacancyId = emp.employerId ? vacancyDocId(emp.employerId, roleKey, placeKey) : null;

  return db.runTransaction(async (tx) => {
    const pref = db.doc(`${COL.postings}/${postingId}`);
    const vref = vacancyId ? db.doc(`${COL.vacancies}/${vacancyId}`) : null;
    const [ps, vs] = await Promise.all([tx.get(pref), vref ? tx.get(vref) : Promise.resolve(null)]);
    const firstSeen = !ps.exists;
    const prior = ps.exists ? ps.data()! : null;
    // Never re-anchor: keep the first observation's interval and label.
    const earliestMs: number | null = prior ? (prior.earliestMs ?? null) : (p.interval?.earliestMs ?? null);
    tx.set(pref, {
      source: p.source, sourceJobId: p.sourceJobId, title: p.title, roleId: p.roleId, track: p.track, seniority: p.seniority,
      governorate: p.place.governorate, metro: p.place.metro, nonEgypt: p.place.nonEgypt,
      employerName: p.employerName, employerNameKey: p.employerNameKey, employerId: emp.employerId, confidential: p.confidential,
      publisher: p.publisher, applyUrl: p.applyUrl, applyEmail: p.recipient.applyEmail, deobfuscated: p.deobfuscated,
      sameDomainJobPage: p.sameDomainJobPage, flags: p.flags,
      disposition: j.check.disposition, channel: j.check.channel, reasons: j.check.reasons,
      ageLabel: prior ? prior.ageLabel ?? null : p.ageLabel,
      observedAtMs: prior ? prior.observedAtMs : p.observedAtMs,
      earliestMs, lastSeenMs: nowMs, vacancyId, ambiguousIdentity,
      ...(firstSeen ? { createdAt: new Date(nowMs) } : {}), updatedAt: new Date(nowMs),
    }, { merge: true });

    if (vref && vs) {
      const v = vs.exists ? vs.data()! : null;
      const vEarliest = [v?.earliestMs, earliestMs].filter((x): x is number => typeof x === 'number');
      const dispositions: JobDisposition[] = [...new Set([...(v?.dispositions ?? []), j.check.disposition])] as JobDisposition[];
      tx.set(vref, {
        employerId: emp.employerId, roleId: p.roleId, track: p.track, title: v?.title ?? p.title,
        governorate: p.place.governorate, metro: p.place.metro, seniority: v?.seniority && v.seniority !== 'unspecified' ? v.seniority : p.seniority,
        // The OLDEST posting date — a repost never makes a vacancy newer (B4).
        earliestMs: vEarliest.length ? Math.min(...vEarliest) : null,
        lastSeenMs: nowMs,
        postingIds: FieldValue.arrayUnion(postingId),
        publishers: p.publisher ? FieldValue.arrayUnion(p.publisher) : v?.publishers ?? [],
        dispositions,
        hasEmail: Boolean(v?.hasEmail) || j.check.channel === 'email',
        hasSite: Boolean(v?.hasSite) || j.check.channel === 'site',
        ambiguousIdentity: Boolean(v?.ambiguousIdentity) || ambiguousIdentity,
        ...(vs.exists ? {} : { createdAt: new Date(nowMs) }), updatedAt: new Date(nowMs),
      }, { merge: true });
    }
    return { postingId, vacancyId, employerId: emp.employerId, ambiguousIdentity, isNewPosting: firstSeen };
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
