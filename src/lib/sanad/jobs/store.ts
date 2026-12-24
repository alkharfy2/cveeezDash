/**
 * B3 + B5 — the shared job pool in Firestore (PLAN.md v1.4; hardened after code review B1).
 *
 *   sanad_postings/{id}           one per (source, sourceJobId) — the latest judged version
 *   sanad_employers/{id}          canonical employers: names, corroborated website domains, apply domains (identity only)
 *   sanad_employer_alias/{key}    `d:<website domain>` / `n:<name key>` / `a:<apply domain>` / `c:<contact>` / `t:<text>` → employer id
 *   sanad_vacancy_rounds/{base}   current recruitment round of (employer, role, place, title seniority)
 *   sanad_vacancies/{base_round}  canonical vacancy; `members` = each posting's CURRENT contribution
 *   sanad_searches/{key}          search cache with a fenced lease (complete / partial / failed)
 *
 * Rules:
 *  • Identity never comes from guessing. Only independently corroborated websites link identities; names stay provisional; an apply-email domain
 *    is used for identity only when the post has neither (Telegram), and NEVER as authority — an agency's
 *    inbox must not become the employer's domain (reviews G2, P8). Name and domain disagreeing → ambiguous.
 *  • A posting is re-judged on its FIRST observed date every time (P6); an older observation never
 *    overwrites a newer one; a stale search lease can't write at all (P7).
 *  • A vacancy's channels, dates and eligibility are recomputed from its members' current versions, and a
 *    posting that moves (corrected place, new round) is detached from its old vacancy (P10, P13).
 *  • 30 days with no sighting closes a recruitment round; a new posting then opens a new vacancy (P12).
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { domainOf, domainWithin, FREE_MAIL_DOMAINS, PUBLISHER_DOMAINS, hasCorrelatedSafetyConflict, type RouteSafetyEvidence, type JobDisposition } from './checks';
import { HIRING_CLIENT, judgePosting, type JudgedPosting, type MxVerdict, type NormalizedPosting } from './normalize';
import { normalizeKeyText } from './fingerprint';
import { unionRequirements } from './requirements-extract';
import { readSanadHolidays } from '../alloc/config';
import type { SanadSeniority } from './roles';
import { roleSpecializations } from './specializations';
import { SANAD_SKILL_IDS, type JobRequirements, type SanadSkillId } from './vocab';
import { planEmployerLedgerMerge } from '../alloc/merge';
import { normalizeText } from '@/lib/funnel/arabic';

export const COL = {
  postings: 'sanad_postings',
  employers: 'sanad_employers',
  alias: 'sanad_employer_alias',
  rounds: 'sanad_vacancy_rounds',
  vacancies: 'sanad_vacancies',
  searches: 'sanad_searches',
  telegramCursors: 'sanad_telegram_cursors',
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
  /** Source-reported website claims; not authority until independently corroborated. */
  websiteDomains: string[];
  /** A corporate apply-email domain — identity for name-less posts only. */
  applyDomain: string | null;
  /** Nothing above, but the ad says where to write: its free-mail address or mobile number, hashed. Like an apply domain it is the INBOX. */
  contactKey?: string | null;
  /** Nothing at all: the ad's own text. It can be shown and is never allocated. */
  textKey?: string | null;
}
/** Read from Latin digits: «٠١٠…» is as common in these ads as «010…». */
const AD_MOBILE = /(?<!\d)(?:\+?2|002)?(01[0125]\d{8})(?!\d)/u;

export function identityEvidence(p: NormalizedPosting): IdentityEvidence {
  const email = p.recipient.applyEmail;
  let applyDomain: string | null = null;
  if (email) {
    const d = domainOf(email);
    if (![...FREE_MAIL_DOMAINS, ...PUBLISHER_DOMAINS].some((b) => domainWithin(d, b))) applyDomain = d;
  }
  const websiteDomains = p.employerDomain ? [p.employerDomain.replace(/^www\./, '')] : [];
  // Found 2026-12-24: 334 of the 407 classified Telegram posts of a week gave only a mobile number or a link, got no employer and so no
  // vacancy, and nobody ever saw them. They are most of the worker jobs and most of the jobs outside Cairo.
  if (p.employerNameKey || websiteDomains.length || applyDomain) return { nameKey: p.employerNameKey, websiteDomains, applyDomain };
  const mobile = AD_MOBILE.exec(normalizeText(`${p.title}\n${p.description}`).replace(/(?<=\d)[ .\-](?=\d)/gu, ''))?.[1];
  const contact = email ? `m:${email.trim().toLowerCase()}` : mobile ? `p:${mobile}` : null;
  return { nameKey: null, websiteDomains, applyDomain, contactKey: contact && h(contact), textKey: contact ? null : p.textKey };
}

export interface EmployerResolution {
  employerId: string | null;
  provisional: boolean;
  /** Evidence conflicted — the posting may be shown but never allocated. */
  ambiguous: boolean;
}

interface EmployerPlan { res: EmployerResolution; write: () => void }

/**
 * Reads everything needed to resolve the employer inside the CALLER's transaction and returns the
 * writes as a closure, so the employer is written only if the whole upsert commits (review B2-P7: a
 * stale worker must not touch identity either).
 *
 * A post with no employer name and no website (Telegram) is keyed by its apply domain (`a:`) — that is the
 * INBOX, not the hiring company. It is never reconciled with a website employer: an agency's mailbox
 * (`clients@recruitco.test`) says nothing about which client is hiring (review B3-R1). Such posts may be
 * counted twice across sources until the Phase F LLM parse supplies the employer name.
 */
async function planEmployer(db: Firestore, tx: Transaction, ev: IdentityEvidence, now: Date, curatedKnown = false): Promise<EmployerPlan> {
  const { nameKey, websiteDomains } = ev;
  const useApply = !nameKey && websiteDomains.length === 0 && ev.applyDomain ? ev.applyDomain : null;
  const none = (res: EmployerResolution): EmployerPlan => ({ res, write: () => {} });
  // Its own ads and nobody else's, so the caps hold per advertiser. A text-only ad keeps one identity per text and stays unallocated.
  const useContact = !nameKey && websiteDomains.length === 0 && !useApply ? ev.contactKey ? `c:${ev.contactKey}` : ev.textKey ? `t:${ev.textKey}` : null : null;
  if (!nameKey && websiteDomains.length === 0 && !useApply && !useContact) return none({ employerId: null, provisional: true, ambiguous: true });

  // ── reads ──
  const dRefs = websiteDomains.map((d) => aliasRef(db, `d:${d}`));
  const nRef = nameKey ? aliasRef(db, `n:${nameKey}`) : null;
  const aRef = useApply ? aliasRef(db, `a:${useApply}`) : useContact ? aliasRef(db, useContact) : null;
  const dSnaps = await Promise.all(dRefs.map((r) => tx.get(r)));
  const nSnap = nRef ? await tx.get(nRef) : null;
  const aSnap = aRef ? await tx.get(aRef) : null;
  const idOf = (s: { exists: boolean; data: () => FirebaseFirestore.DocumentData | undefined } | null) => (s?.exists ? (s.data()!.employerId as string) : null);

  const domainHits = new Set(dSnaps.filter((s) => s.exists).map((s) => s.data()!.employerId as string));
  const nameHit = idOf(nSnap);
  const applyHit = idOf(aSnap);
  if (domainHits.size > 1) return none({ employerId: null, provisional: false, ambiguous: true });

  // A matching poster-supplied job-page link is not independent evidence (checkJob).
  // Read established aliases for conflicts, but never bind a new name/domain or fold a
  // provisional employer/ledger on that claim. Existing established pairs keep reading.
  if (!curatedKnown && websiteDomains.length) {
    const knownDomain = [...domainHits][0] ?? null;
    if (knownDomain && knownDomain !== nameHit)
      return none({ employerId: null, provisional: true, ambiguous: true });
    if (knownDomain && nameHit)
      return none({ employerId: nameHit, provisional: false, ambiguous: false });
    if (nameHit) {
      const employer = (await tx.get(db.doc(`${COL.employers}/${nameHit}`))).data();
      if ((employer?.domains ?? []).length)
        return none({ employerId: null, provisional: false, ambiguous: true });
    }
    // Keep the website association only in the posting's identityEvidence. A website
    // without a name has no corroborated employer identity and cannot be allocated.
    return planEmployer(db, tx, { ...ev, websiteDomains: [], applyDomain: null }, now);
  }

  let employerId: string | null = null;
  let repointName = false;
  const absorbed: string[] = [];
  if (domainHits.size === 1) {
    employerId = [...domainHits][0];
    if (nameHit && nameHit !== employerId) {
      const other = await tx.get(db.doc(`${COL.employers}/${nameHit}`));
      // The name belongs to an employer with its OWN website → two real companies disagree (P8).
      if ((other.exists ? (other.data()!.domains ?? []) : []).length > 0) return none({ employerId: null, provisional: false, ambiguous: true });
      repointName = true; // a provisional name record → fold it in (G9)
      absorbed.push(nameHit);
    }
  } else if (nameHit) {
    const emp = await tx.get(db.doc(`${COL.employers}/${nameHit}`));
    // Same name, different website → a namesake, never merged by name.
    if (websiteDomains.length > 0 && (emp.exists ? (emp.data()!.domains ?? []) : []).length > 0) {
      return none({ employerId: null, provisional: false, ambiguous: true });
    }
    employerId = nameHit;
  } else if (applyHit) {
    employerId = applyHit;
  }

  const id = employerId ?? h(`${websiteDomains[0] ?? ''}|${nameKey ?? ''}|${useApply ?? useContact ?? ''}|${now.getTime()}|${Math.random()}`, 20);
  const isNew = employerId === null;
  const writeLedgerMerge = await planEmployerLedgerMerge(db, tx, absorbed, id, now.getTime());
  return {
    res: { employerId: id, provisional: websiteDomains.length === 0, ambiguous: !!useContact && !ev.contactKey },
    write: () => {
      writeLedgerMerge();
      const ref = (x: string) => db.doc(`${COL.employers}/${x}`);
      if (isNew) {
        tx.set(ref(id), {
          names: nameKey ? [nameKey] : [], domains: websiteDomains, applyDomains: useApply ? [useApply] : [],
          provisional: websiteDomains.length === 0, createdAt: now, updatedAt: now,
        });
      } else {
        tx.set(ref(id), {
          ...(nameKey ? { names: FieldValue.arrayUnion(nameKey) } : {}),
          ...(websiteDomains.length ? { domains: FieldValue.arrayUnion(...websiteDomains), provisional: false } : {}),
          ...(useApply ? { applyDomains: FieldValue.arrayUnion(useApply) } : {}),
          updatedAt: now,
        }, { merge: true });
      }
      dSnaps.forEach((s, i) => { if (!s.exists) tx.set(dRefs[i], { employerId: id, at: now }); });
      if (nRef && (!nameHit || repointName)) tx.set(nRef, { employerId: id, at: now });
      if (aRef && !applyHit) tx.set(aRef, { employerId: id, at: now });
      for (const x of absorbed) tx.set(ref(x), { mergedInto: id, updatedAt: now }, { merge: true });
    },
  };
}

export async function resolveEmployer(db: Firestore, ev: IdentityEvidence, opts: { curatedKnown?: boolean } = {}): Promise<EmployerResolution> {
  return db.runTransaction(async (tx) => {
    const plan = await planEmployer(db, tx, ev, new Date(), opts.curatedKnown === true);
    plan.write();
    return plan.res;
  });
}
// ── Vacancies ────────────────────────────────────────────────────────────────

export interface VacancyMember extends RouteSafetyEvidence {
  disposition: JobDisposition;
  channel: 'email' | 'site' | null;
  earliestMs: number | null;
  lastSeenMs: number;
  ambiguous: boolean;
  requirements?: JobRequirements | null;
  seniority?: SanadSeniority;
  skills: SanadSkillId[];
  employerNameKey: string | null;
  /** Present only when the source states a deadline, so older members compare unchanged (S2#11). */
  validThroughMs?: number;
}

const ELIGIBLE: readonly JobDisposition[] = ['email_auto', 'email_needs_approval', 'kit'];

/** Every aggregate is derived from the members' CURRENT versions — nothing is unioned forever (P10). */
export function aggregateMembers(members: Record<string, VacancyMember>) {
  const list = Object.values(members);
  const dates = list.map((m) => m.earliestMs).filter((x): x is number => typeof x === 'number');
  const live = list.filter((m) => ELIGIBLE.includes(m.disposition) && !hasCorrelatedSafetyConflict(m, list));
  const seniorities = [...new Set((live.length ? live : list).flatMap((m) =>
    m.seniority && m.seniority !== 'unspecified' ? [m.seniority] : []))];
  const seniority: SanadSeniority = seniorities.length === 1 ? seniorities[0] : 'unspecified';
  // The earliest stated deadline of a live member closes the vacancy (fail closed, S2#11).
  const deadlines = live.flatMap((m) => typeof m.validThroughMs === 'number' ? [m.validThroughMs] : []);
  return {
    ...(deadlines.length ? { validThroughMs: Math.min(...deadlines) } : {}),
    memberCount: list.length,
    earliestMs: dates.length ? Math.min(...dates) : null,
    // An emptied vacancy keeps its last sighting (it is simply ineligible, not unknown).
    ...(list.length ? { lastSeenMs: Math.max(...list.map((m) => m.lastSeenMs)) } : {}),
    dispositions: [...new Set(list.map((m) => m.disposition))].sort(),
    eligible: live.length > 0,
    eligibleEmail: live.some((m) => m.channel === 'email'),
    eligibleKit: live.some((m) => m.channel === 'site'),
    ambiguousIdentity: list.some((m) => m.ambiguous),
    requirements: live.some((m) => m.requirements == null) ? null
      : unionRequirements(live.flatMap((m) => m.requirements ? [m.requirements] : [])),
    seniority,
    skills: SANAD_SKILL_IDS.filter((id) => live.some((m) => (m.skills ?? []).includes(id))),
    employerNameKeys: [...new Set(list.flatMap((m) => m.employerNameKey != null ? [m.employerNameKey] : []))].sort(),
    confidential: !list.some((m) => m.employerNameKey != null),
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
  holidays?: ReadonlySet<string>;
  mx?: Readonly<Record<string, MxVerdict>>;
  /** Existing independent corroboration signal; never copied from source metadata. */
  curatedKnown?: boolean;
  /** When collected under a search lease: the write is refused unless that lease is still ours (P7). */
  fence?: { key: string; fence: number };
}

/**
 * Store one posting and attach it to its vacancy. The posting is (re-)judged INSIDE the transaction on
 * its first observed interval, so a re-observation never looks younger than it is (P6).
 */
export async function upsertPosting(db: Firestore, posting: NormalizedPosting, opts: UpsertOptions): Promise<UpsertResult> {
  const holidays = opts.holidays ?? await readSanadHolidays(db);
  const postingId = postingDocId(posting.source, posting.sourceJobId);
  // An inbox-keyed post (no name, no website) is its own vacancy per distinct text: two clients advertised
  // through one agency inbox must not merge (B3-R1). An identical re-post still merges.
  const inboxKeyed = !posting.employerNameKey && !posting.employerDomain;
  // Only the newer tracks' languages/stacks split a vacancy; engineering/accounting vacancy ids never move.
  const ids = roleSpecializations(posting.title, posting.roleId);
  const roleKey = (posting.roleId ?? `t:${h(normalizeKeyText(posting.title), 12)}`) + (inboxKeyed ? `|txt:${posting.textKey}` : '')
    + (ids.length ? `|sp:${ids.join(',')}` : '');
  const placeKey = posting.place.conflict ? 'conflict'
    : posting.place.governorate ?? posting.place.metro ?? (posting.place.nonEgypt ? 'non_eg'
      : posting.place.governorates?.length ? `list:${posting.place.governorates.join(',')}` : 'unknown');

  return db.runTransaction(async (tx: Transaction) => {
    const now = new Date(opts.nowMs);
    // ── reads (all before any write) ──
    // The lease is checked FIRST, so a stale worker writes nothing at all — not even an employer (B2-P7).
    if (opts.fence) {
      const s = await tx.get(db.doc(`${COL.searches}/${opts.fence.key}`));
      if (!s.exists || s.data()!.state !== 'leased' || s.data()!.fence !== opts.fence.fence) throw new StaleLeaseError();
    }
    const empPlan = await planEmployer(db, tx, identityEvidence(posting), now, opts.curatedKnown === true);
    const emp = empPlan.res;
    const ambiguous = emp.ambiguous || !emp.employerId || !posting.roleId || placeKey === 'unknown' || placeKey === 'conflict';
    const base = emp.employerId ? h(`${emp.employerId}|${roleKey}|${placeKey}|${posting.titleSeniority}`, 28) : null;

    const pref = db.doc(`${COL.postings}/${postingId}`);
    const ps = await tx.get(pref);
    const prior = ps.exists ? ps.data()! : null;
    // Never re-anchor: the first observation's interval is this posting's date forever.
    const interval = prior
      ? (typeof prior.earliestMs === 'number' ? { earliestMs: prior.earliestMs, latestMs: prior.latestMs ?? prior.earliestMs } : null)
      : posting.interval;
    const ageLabel = prior ? prior.ageLabel ?? null : posting.ageLabel;

    if (prior && typeof prior.lastSeenMs === 'number' && prior.lastSeenMs > opts.nowMs) {
      const judged = judgePosting({ ...posting, interval, ageLabel }, { nowMs: opts.nowMs, mx: opts.mx, holidays, curatedKnown: opts.curatedKnown === true });
      return { postingId, vacancyId: prior.vacancyId ?? null, employerId: prior.employerId ?? null, ambiguousIdentity: Boolean(prior.ambiguousIdentity), isNewPosting: false, skipped: 'older_observation' as const, judged };
    }

    // Recruitment round (P12, Q3): the pointer is read every time; only a sighting of the CURRENT round
    // refreshes it, so an old round resurfacing can't keep a dead round open for new postings.
    let vacancyId: string | null = null;
    let roundRef: DocumentReference | null = null;
    let pointer: { round: number; vacancyId: string | null; lastSeenMs: number } | null = null;
    let round = 0;
    if (base) {
      roundRef = db.doc(`${COL.rounds}/${base}`);
      const rs = await tx.get(roundRef);
      const r = rs.exists ? rs.data()! : null;
      pointer = r ? { round: r.round ?? 1, vacancyId: r.vacancyId ?? null, lastSeenMs: typeof r.lastSeenMs === 'number' ? r.lastSeenMs : 0 } : null;
      if (prior?.vacancyBase === base && prior.vacancyId) {
        vacancyId = prior.vacancyId; // a posting stays in the round it joined
      } else {
        round = !pointer ? 1 : (opts.nowMs - pointer.lastSeenMs > ROUND_GAP_MS ? pointer.round + 1 : pointer.round);
        vacancyId = `${base}_${round}`;
      }
    }
    const vref = vacancyId ? db.doc(`${COL.vacancies}/${vacancyId}`) : null;
    const vs = vref ? await tx.get(vref) : null;
    const oldVacancyId: string | null = prior?.vacancyId && prior.vacancyId !== vacancyId ? prior.vacancyId : null;
    const oldRef = oldVacancyId ? db.doc(`${COL.vacancies}/${oldVacancyId}`) : null;
    const os = oldRef ? await tx.get(oldRef) : null;

    // Judge on the vacancy's OLDEST date: a repost under a new source id never looks younger (B2-P6).
    const v = vs?.exists ? vs.data()! : null;
    const vacancyEarliest = typeof v?.earliestMs === 'number' ? v.earliestMs : null;
    const ownEarliest = interval?.earliestMs ?? null;
    const judgeEarliest = [ownEarliest, vacancyEarliest].filter((x): x is number => x !== null);
    const judgeInterval = judgeEarliest.length ? { earliestMs: Math.min(...judgeEarliest), latestMs: interval?.latestMs ?? Math.min(...judgeEarliest) } : null;
    const judged = judgePosting({ ...posting, interval: judgeInterval, ageLabel }, { nowMs: opts.nowMs, mx: opts.mx, holidays, curatedKnown: opts.curatedKnown === true });

    // ── writes ──
    const p = judged.posting;
    const content = {
      source: p.source, sourceJobId: p.sourceJobId, sourceUrl: p.sourceUrl ?? null, title: p.title, description: p.description,
      roleId: p.roleId, track: p.track, seniority: p.seniority,
      titleSeniority: p.titleSeniority, governorate: p.place.governorate, metro: p.place.metro, nonEgypt: p.place.nonEgypt,
      ...(p.place.governorates?.length ? { governorates: p.place.governorates } : {}),
      placeConflict: p.place.conflict, employerName: p.employerName, employerNameKey: p.employerNameKey,
      identityEvidence: identityEvidence(posting),
      employerId: emp.employerId, confidential: p.confidential, publisher: p.publisher, applyUrl: p.applyUrl,
      applyEmail: p.recipient.applyEmail, applyContext: p.applyContext, deobfuscated: p.deobfuscated,
      sameDomainJobPage: p.sameDomainJobPage, flags: p.flags,
      requirements: p.requirements, skills: p.skills,
      disposition: judged.check.disposition, channel: judged.check.channel, reasons: judged.check.reasons,
      eligible: ELIGIBLE.includes(judged.check.disposition),
      ageLabel, observedAtMs: prior ? prior.observedAtMs : p.observedAtMs,
      earliestMs: ownEarliest, latestMs: interval?.latestMs ?? null, judgedEarliestMs: judgeInterval?.earliestMs ?? null,
      lastSeenMs: opts.nowMs, vacancyId, vacancyBase: base, ambiguousIdentity: ambiguous,
      ...(p.validThroughMs !== null ? { validThroughMs: p.validThroughMs } : {}),
    };
    // Compare persisted content and decisions, including age/MX rejudging; timestamps alone do not
    // justify rewriting descriptions, employer arrays or the whole vacancy member map.
    const unchangedExceptDescription = prior && (prior.validThroughMs ?? null) === p.validThroughMs
      && Object.entries(content).every(([key, value]) =>
        key === 'lastSeenMs' || key === 'description' || isDeepStrictEqual(prior[key], value));
    const unchanged = unchangedExceptDescription && prior.description === content.description;
    if (unchanged) {
      if (prior.lastSeenMs !== opts.nowMs) tx.update(pref, { lastSeenMs: opts.nowMs });
    } else {
      empPlan.write();
      tx.set(pref, { ...content, createdAt: prior?.createdAt ?? now, updatedAt: now });
    }

    if (vref && vs) {
      const members: Record<string, VacancyMember> = { ...(v?.members ?? {}) };
      members[postingId] = { disposition: judged.check.disposition, channel: judged.check.channel, earliestMs: ownEarliest, lastSeenMs: opts.nowMs, ambiguous,
        flags: p.flags, reasons: judged.check.reasons, applyEmail: p.recipient.applyEmail, applyUrl: p.applyUrl,
        requirements: p.requirements, seniority: p.seniority, skills: p.skills, employerNameKey: p.employerNameKey,
        ...(p.validThroughMs !== null ? { validThroughMs: p.validThroughMs } : {}) };
      const priorMember = v?.members?.[postingId];
      const member = members[postingId];
      const sameMember = priorMember && (priorMember.validThroughMs ?? null) === p.validThroughMs
        && Object.entries(member).every(([key, value]) => key === 'lastSeenMs' || isDeepStrictEqual(priorMember[key], value));
      const aggregate = aggregateMembers(members);
      const description = aggregate.confidential || HIRING_CLIENT.test(normalizeKeyText(p.title + '\n' + p.description))
        ? p.description : null;
      if (unchangedExceptDescription && sameMember && v?.description === description && v?.applyUrl === p.applyUrl && v?.applyEmail === p.recipient.applyEmail) {
        if (priorMember.lastSeenMs !== opts.nowMs) tx.update(vref, {
          [`members.${postingId}.lastSeenMs`]: opts.nowMs,
          lastSeenMs: Math.max(v.lastSeenMs ?? 0, opts.nowMs),
        });
      } else tx.set(vref, {
        employerId: emp.employerId, roleId: p.roleId, track: p.track, title: v?.title ?? p.title,
        governorate: p.place.governorate, metro: p.place.metro, titleSeniority: p.titleSeniority,
        ...(p.place.governorates?.length ? { governorates: p.place.governorates } : {}),
        nonEgypt: p.place.nonEgypt, placeConflict: p.place.conflict,
        description, applyUrl: p.applyUrl, applyEmail: p.recipient.applyEmail,
        publishers: [...new Set([...((v?.publishers as string[] | undefined) ?? []), ...(p.publisher ? [p.publisher] : [])])],
        members, ...aggregate, base, round: v?.round ?? round,
        ...(vs.exists ? {} : { createdAt: now }), updatedAt: now,
      }, { merge: false });
      // The pointer follows the current round only, and only forward in time.
      if (roundRef && (!pointer || round > pointer.round || (pointer.vacancyId === vacancyId && pointer.lastSeenMs < opts.nowMs))) {
        tx.set(roundRef, {
          round: round > (pointer?.round ?? 0) ? round : pointer!.round,
          vacancyId: round > (pointer?.round ?? 0) ? vacancyId : pointer!.vacancyId,
          lastSeenMs: Math.max(pointer?.lastSeenMs ?? 0, opts.nowMs), updatedAt: now,
        });
      }
    }
    if (oldRef && os?.exists) {
      const members: Record<string, VacancyMember> = { ...(os.data()!.members ?? {}) };
      delete members[postingId];
      tx.update(oldRef, { members, ...aggregateMembers(members), updatedAt: now });
    }
    return { postingId, vacancyId, employerId: emp.employerId, ambiguousIdentity: ambiguous, isNewPosting: !prior, judged };
  });
}
/** Close only an explicitly observed source id, retaining other live members of its vacancy. */
export async function closePosting(db: Firestore, source: string, sourceJobId: string, nowMs: number): Promise<void> {
  const id = postingDocId(source, sourceJobId), ref = db.doc(`${COL.postings}/${id}`);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref), post = snap.data();
    if (!post || post.source !== source || post.sourceJobId !== sourceJobId
      || post.lastSeenMs > nowMs
      || (typeof post.closedAtMs === 'number' && post.closedAtMs >= (post.lastSeenMs ?? 0))) return;
    const vref = post.vacancyId ? db.doc(`${COL.vacancies}/${post.vacancyId}`) : null;
    const vacancy = vref ? await tx.get(vref) : null;
    const members: Record<string, VacancyMember> = { ...(vacancy?.data()?.members ?? {}) };
    if (members[id]) members[id] = { ...members[id], disposition: 'drop', channel: null };
    const updatedAt = new Date(nowMs);
    tx.update(ref, { disposition: 'drop', channel: null, eligible: false, closedAtMs: nowMs, updatedAt });
    if (vref && vacancy?.exists) tx.update(vref, { members, ...aggregateMembers(members), updatedAt });
  });
}
// ── B3 search cache with a fenced lease ──────────────────────────────────────

export type SearchState = 'leased' | 'complete' | 'partial' | 'failed';

export interface SearchClaim {
  status: 'cached' | 'busy' | 'deferred' | 'leased';
  fence?: number;
  postingIds?: string[];
  pending?: NormalizedPosting[];
}

export const searchKey = (roleId: string, cityId: string, window: string, ymd: string) => `${roleId}__${cityId}__${window}__${ymd}`;

/** Claim a search for this Cairo day. A complete entry is reused (the owner's "never pay twice"). */
export async function claimSearch(db: Firestore, key: string, owner: string, nowMs: number, leaseMs = 120_000): Promise<SearchClaim> {
  const ref = db.doc(`${COL.searches}/${key}`);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const d = s.exists ? s.data()! : null;
    if (d?.state === 'complete') return { status: 'cached', postingIds: d.postingIds ?? [] };
    if (typeof d?.retryAfterMs === 'number' && d.retryAfterMs > nowMs) return { status: 'deferred' };
    if (d?.state === 'leased' && typeof d.leaseUntilMs === 'number' && d.leaseUntilMs > nowMs) return { status: 'busy' };
    const fence = (typeof d?.fence === 'number' ? d.fence : 0) + 1;
    tx.set(ref, { state: 'leased', fence, leaseOwner: owner, leaseUntilMs: nowMs + leaseMs, updatedAt: new Date(nowMs) }, { merge: true });
    return { status: 'leased', fence, pending: d?.pending, postingIds: d?.postingIds ?? [] };
  });
}

/** Finish a claimed search. Ignored if another worker has since taken the lease (fencing). */
export async function finishSearch(
  db: Firestore, key: string, fence: number,
  result: { state: Exclude<SearchState, 'leased'>; postingIds: string[]; requests: number; error?: string | null; nowMs: number; pending?: NormalizedPosting[] },
): Promise<boolean> {
  const ref = db.doc(`${COL.searches}/${key}`);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || s.data()!.fence !== fence || s.data()!.state !== 'leased') return false;
    tx.set(ref, {
      state: result.state, postingIds: result.postingIds, requests: FieldValue.increment(result.requests),
      error: result.error ?? null, pending: result.pending ?? null,
      retryAfterMs: result.state === 'failed' && result.requests > 0 ? result.nowMs + 12 * 3_600_000 : null, leaseUntilMs: null, finishedAt: new Date(result.nowMs), updatedAt: new Date(result.nowMs),
    }, { merge: true });
    return true;
  });
}

/** Checkpoint the bounded paid page BEFORE processing it. A recovered lease resumes this page. */
export async function saveSearchPage(db: Firestore, key: string, fence: number, pending: NormalizedPosting[], requests: number, nowMs: number): Promise<boolean> {
  // Leave room below Firestore's 1 MiB document limit for ids and lease metadata. Reject, never truncate.
  if (pending.length > 100 || Buffer.byteLength(JSON.stringify(pending), 'utf8') > 700_000) throw new Error('search_page_too_large');
  const ref = db.doc(`${COL.searches}/${key}`);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || s.data()!.state !== 'leased' || s.data()!.fence !== fence) return false;
    tx.update(ref, { pending, postingIds: [], requests: FieldValue.increment(requests), updatedAt: new Date(nowMs) });
    return true;
  });
}
