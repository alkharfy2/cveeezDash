/**
 * B3/B7 daily refresh (dry): for each (role, city) pair, use today's cached search or run ONE budgeted
 * JSearch page; read the allowlisted public Telegram channels; then normalise, judge (B6) and merge every
 * posting into the pool (B5).
 *
 * Inert by itself — the cron route decides whether it may run (SANAD_ENABLED + SANAD_JOBS_COLLECT, working
 * days only). Public job data only; nothing is sent to anyone.
 *
 * Bounded: a wall-clock deadline stops new work (review P14), the provider's own remaining quota caps the
 * run as well as the local ledger (P9), and every write checks its search lease (P7).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { readSanadHolidays } from '../alloc/config';
import { warnHolidayCoverage } from './dates';
import { reserveBudget, settleBudget, type BudgetCaps, type BudgetPool } from '../budget/ledger';
import { fetchJSearch, fetchJSearchUsage } from '../sources/jsearch';
import { keyId } from '../sources/keyring';
import type { RawPosting } from '../sources/types';
import { checkMx, type MxDeps } from './verify';
import { mxVerdict, normalizePosting, type MxVerdict, type NormalizedPosting } from './normalize';
import { placeFromChannel, type Governorate } from './places';
import { buildJSearchParams, classifyRole, PHASE_B_SEED, phraseMatcher, SANAD_ROLES, type SanadSearch, type SanadSearchWindow } from './roles';
import type { TelegramChannel, TelegramChannelKind } from '../sources/telegram';
import { sanadLog } from '../redact';
import { COL, claimSearch, finishSearch, saveSearchPage, searchKey, StaleLeaseError, upsertPosting } from './store';
import { recordSourceRun } from '../ops/source-alerts';
import type { OpsAlertDeps } from '../ops/alert';

export interface CollectDeps {
  db: Firestore;
  holidays?: ReadonlySet<string>;
  nowMs: number;
  apiKey?: string;
  apiKeys?: string[];
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  seed?: readonly SanadSearch[];
  window?: SanadSearchWindow;
  owner?: string;
  caps?: BudgetCaps;
  /** Cron supply uses paid; free funnel searches share the same cache. */
  pool?: BudgetPool;
  /** Wall-clock deadline (ms since epoch). No new pair starts within 30 s of it. */
  deadlineMs?: number;
  /** Real clock, for the deadline only (tests inject it). */
  clock?: () => number;
  /** Ask the provider how many requests are left before spending (default true). */
  checkProviderQuota?: boolean;
  mx?: MxDeps;
  alertDeps?: Omit<OpsAlertDeps, 'db'>;
  /** Searches read side by side (default 1). One search takes ~14 s, so one lane ends a 30-search run at the deadline halfway. */
  lanes?: number;
  /** The name its health is recorded under (default «jsearch»). */
  source?: string;
}

export interface CollectSummary {
  pairs: number;
  cached: number;
  busy: number;
  deferred: number;
  fetched: number;
  failed: number;
  budgetDenied: string | null;
  stoppedBy: 'deadline' | 'provider_quota' | 'provider_quota_unknown' | 'budget' | 'quota_or_auth' | 'rate_limited' | null;
  providerRemaining: number | null;
  keys: { id: string; remaining: number | null; requests: number; state: 'ok' | 'exhausted' | 'unauthorized' | 'unknown' | 'unused' }[];
  requests: number;
  postings: number;
  newPostings: number;
  byDisposition: Record<string, number>;
  errors: string[];
}

const SAFETY_MS = 30_000;
/** Pages written by a template: on 2026-12-24 five «companies» wanted the same private driver in Minya «في تخصص التقنية». No such jobs exist. */
const SPUN_PUBLISHERS: ReadonlySet<string> = new Set(['وظائف مصر والعرب']);

type Deadline = { deadlineMs?: number; clock: () => number };
/** Inside a batch, stop with this much time left — each step (MX ≤ 5 s, one transaction) is short. */
const STEP_MARGIN_MS = 10_000;
const pastDeadline = (d: Deadline, margin: number) => d.deadlineMs !== undefined && d.clock() > d.deadlineMs - margin;

// Production DNS only: injected resolvers have isolated caches (tests must never inherit real DNS).
const processMxCache = new Map<string, { verdict: MxVerdict; expiresMs: number }>();
const MX_CACHE_LIMIT = 512;

/** Resolve distinct domains with at most four active lookups and one per-run cache entry. */
export async function mxForPostings(raws: readonly RawPosting[], cache: Map<string, MxVerdict>, deps?: MxDeps, deadline?: Deadline): Promise<Record<string, MxVerdict>> {
  return mxForNormalized(raws.map(normalizePosting), cache, deps, deadline);
}

export async function mxForNormalized(postings: readonly NormalizedPosting[], cache: Map<string, MxVerdict>, deps?: MxDeps, deadline?: Deadline): Promise<Record<string, MxVerdict>> {
  const domains = [...new Set(postings.flatMap((p) => p.recipient.applyEmail
    ? [p.recipient.applyEmail.slice(p.recipient.applyEmail.lastIndexOf('@') + 1).toLowerCase()] : []))];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, domains.length) }, async () => {
    while (next < domains.length) {
      if (deadline && pastDeadline(deadline, STEP_MARGIN_MS)) break;
      const domain = domains[next++];
      if (cache.has(domain)) continue;
      const cached = !deps?.resolveMx ? processMxCache.get(domain) : undefined;
      if (cached && cached.expiresMs > Date.now()) { cache.set(domain, cached.verdict); continue; }
      const r = await checkMx(domain, deps).catch(() => null);
      const verdict = mxVerdict(r?.reason);
      cache.set(domain, verdict);
      if (!deps?.resolveMx) {
        processMxCache.delete(domain);
        if (processMxCache.size >= MX_CACHE_LIMIT) processMxCache.delete(processMxCache.keys().next().value!);
        processMxCache.set(domain, { verdict, expiresMs: Date.now() + (verdict === 'unknown' ? 30_000 : 15 * 60_000) });
      }
    }
  }));
  return Object.fromEntries(cache);
}

export async function storeAll(
  db: Firestore, raws: readonly NormalizedPosting[], nowMs: number, mx: Record<string, MxVerdict>,
  fence: { key: string; fence: number } | undefined, s: { postings: number; newPostings: number; byDisposition: Record<string, number>; errors: string[] },
  label: string, holidays: ReadonlySet<string>, deadline?: Deadline,
): Promise<{ ids: string[]; partial: boolean; stale: boolean; timedOut: boolean; pending: NormalizedPosting[] }> {
  const ids: string[] = [];
  let partial = false;
  const pending: NormalizedPosting[] = [];
  for (const [index, raw] of raws.entries()) {
    if (deadline && pastDeadline(deadline, STEP_MARGIN_MS)) return { ids, partial: true, stale: false, timedOut: true, pending: [...pending, ...raws.slice(index)] };
    try {
      const up = await upsertPosting(db, raw, { nowMs, mx, fence, holidays });
      ids.push(up.postingId);
      if (up.skipped) continue;
      s.postings++;
      if (up.isNewPosting) s.newPostings++;
      const d = up.judged.check.disposition;
      s.byDisposition[d] = (s.byDisposition[d] ?? 0) + 1;
    } catch (err) {
      if (err instanceof StaleLeaseError) return { ids, partial: true, stale: true, timedOut: false, pending: [...pending, ...raws.slice(index)] };
      partial = true;
      pending.push(raw);
      s.errors.push(`${label}: store ${err instanceof Error ? err.message : String(err)}`.slice(0, 300));
    }
  }
  return { ids, partial, stale: false, timedOut: false, pending };
}

/** One posting takes over a second to store, so a source with hundreds goes side by side. An employer's ads stay in one lane: they share its record. */
export async function storeInLanes(
  db: Firestore, postings: readonly NormalizedPosting[], nowMs: number, mx: Record<string, MxVerdict>,
  s: { postings: number; newPostings: number; byDisposition: Record<string, number>; errors: string[] },
  label: string, holidays: ReadonlySet<string>, deadline: Deadline, lanes = 6,
): Promise<{ pending: number }> {
  const groups = new Map<string, NormalizedPosting[]>();
  for (const p of postings) { const key = p.employerNameKey ?? p.sourceJobId; groups.set(key, [...groups.get(key) ?? [], p]); }
  const queue = [...groups.values()];
  let pending = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => {
    for (let group = queue.shift(); group; group = queue.shift()) pending += (await storeAll(db, group, nowMs, mx, undefined, s, label, holidays, deadline)).pending.length;
  }));
  return { pending };
}

export async function collectSeed(deps: CollectDeps): Promise<CollectSummary> {
  try {
    const result = await collectSeedRun(deps);
    if (result.requests || result.failed || ['provider_quota_unknown', 'provider_quota'].includes(result.stoppedBy ?? '')) {
      await recordSourceRun({ db: deps.db, ...deps.alertDeps }, { source: deps.source ?? 'jsearch', nowMs: deps.nowMs,
        // One slow search of many is not a stopped source (2026-12-24: 18 of 19 worked and the owner was told it had stopped).
        ok: result.errors.length * 2 < Math.max(1, result.fetched + result.failed)
          && !['provider_quota_unknown', 'provider_quota', 'quota_or_auth'].includes(result.stoppedBy ?? ''), yielded: result.postings });
    }
    return result;
  } catch (error) {
    await recordSourceRun({ db: deps.db, ...deps.alertDeps }, { source: deps.source ?? 'jsearch', nowMs: deps.nowMs, ok: false, yielded: 0 });
    throw error;
  }
}

async function collectSeedRun(deps: CollectDeps): Promise<CollectSummary> {
  const holidays = deps.holidays ?? await readSanadHolidays(deps.db);
  warnHolidayCoverage(deps.nowMs);
  const seed = deps.seed ?? PHASE_B_SEED;
  const window = deps.window ?? 'today';
  const owner = deps.owner ?? `collect-${deps.nowMs}`;
  const clock = deps.clock ?? Date.now;
  const ymd = businessYmd(deps.nowMs);
  const mxCache = new Map<string, MxVerdict>();
  const apiKeys = deps.apiKeys ?? (deps.apiKey ? [deps.apiKey] : []);
  const s: CollectSummary = {
    pairs: seed.length, cached: 0, busy: 0, deferred: 0, fetched: 0, failed: 0, budgetDenied: null, stoppedBy: null,
    providerRemaining: null, keys: apiKeys.map(key => ({ id: keyId(key), remaining: null, requests: 0, state: 'unused' })),
    requests: 0, postings: 0, newPostings: 0, byDisposition: {}, errors: [],
  };

  if (deps.checkProviderQuota !== false) {
    for (const [index, apiKey] of apiKeys.entries()) {
      const usage = await fetchJSearchUsage({ apiKey, baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl });
      s.keys[index].remaining = usage?.remaining ?? null;
      s.keys[index].state = !usage ? 'unknown' : usage.remaining <= 0 ? 'exhausted' : 'unused';
    }
    // Fail closed: without the provider's own count we don't know what is left this period (B2-P9).
    if (s.keys.every(k => k.remaining === null)) { s.stoppedBy = 'provider_quota_unknown'; return s; }
    s.providerRemaining = s.keys.reduce((sum, k) => sum + Math.max(0, k.remaining ?? 0), 0);
  }
  const usable = s.keys.flatMap((k, index) => deps.checkProviderQuota === false || (k.remaining ?? 0) > 0 ? [index] : []);
  let current = 0;
  const advanceSpent = () => {
    while (current < usable.length) {
      const k = s.keys[usable[current]];
      if (k.remaining === null || k.requests < k.remaining) break;
      k.state = 'exhausted'; current++;
    }
  };
  if (!usable.length) { s.stoppedBy = 'provider_quota'; return s; }
  const deadline: Deadline = { deadlineMs: deps.deadlineMs, clock };

  // Lanes share a key: only the first to find it spent moves on, or the next key would be skipped unread.
  const leaveKey = (keyIndex: number) => { if (usable[current] === keyIndex) current++; };
  const queue: SanadSearch[] = [...seed];
  let consecutiveRateLimits = 0;
  const lane = async (): Promise<void> => {
    pairs: for (let pair = queue.shift(); pair && !s.stoppedBy; pair = queue.shift()) {
      const { roleId, cityId } = pair;
      if (deps.deadlineMs !== undefined && clock() > deps.deadlineMs - SAFETY_MS) { s.stoppedBy = 'deadline'; break; }
      advanceSpent();
      if (current >= usable.length) { s.stoppedBy = 'provider_quota'; break; }

      const key = searchKey(roleId, cityId, window, ymd);
      const claim = await claimSearch(deps.db, key, owner, deps.nowMs);
      if (claim.status === 'cached') { s.cached++; continue; }
      if (claim.status === 'busy') { s.busy++; continue; }
      if (claim.status === 'deferred') { s.deferred++; continue; }
      const fence = claim.fence!;

      let postings = claim.pending;
      if (!postings) {
        const params = buildJSearchParams(roleId, cityId, window, 1);
        let pairRequests = 0;
        // Rotate keys for THIS pair: an exhausted, rejected or capped key hands the same search to the next one.
        for (;;) {
          advanceSpent();
          if (current >= usable.length) { s.stoppedBy = 'provider_quota'; break pairs; }
          const keyIndex = usable[current], stats = s.keys[keyIndex];
          const attemptId = `${key}#${fence}#${keyIndex}`;
          const reserved = await reserveBudget(deps.db, {
            api: 'jsearch', pool: deps.pool ?? 'paid', amount: params.num_pages, attemptId, caps: deps.caps, nowMs: deps.nowMs, provider: stats.id,
          });
          if (!reserved.ok) {
            if (reserved.reason === 'provider_cap') {
              stats.state = 'exhausted'; leaveKey(keyIndex);
              if (current < usable.length) continue;
            }
            s.budgetDenied = reserved.reason ?? 'denied';
            s.stoppedBy = 'budget';
            await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: pairRequests, error: `budget:${s.budgetDenied}`, nowMs: deps.nowMs });
            break pairs;
          }

          // Counted before the answer, so the other lanes see this key's last request go.
          s.requests += params.num_pages;
          pairRequests += params.num_pages;
          stats.requests += params.num_pages;
          const res = await fetchJSearch(params, { apiKey: apiKeys[keyIndex], baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl, nowMs: deps.nowMs });
          // Billed pages: known on success; ambiguous on failure → keep the whole reservation.
          // The ledger settles against the provider recorded on the reservation.
          await settleBudget(deps.db, { api: 'jsearch', period: reserved.period!, attemptId, actual: res.ok ? res.pagesRequested : null });
          if (stats.state !== 'unauthorized' && stats.state !== 'exhausted') stats.state = stats.remaining !== null && stats.requests >= stats.remaining ? 'exhausted' : 'ok';
          if (!res.ok) {
            if (res.error === 'quota_exhausted' || res.error === 'unauthorized') {
              stats.state = res.error === 'unauthorized' ? 'unauthorized' : 'exhausted';
              leaveKey(keyIndex);
              if (current < usable.length) continue;
            }
            s.failed++;
            s.errors.push(`${key}: ${res.error}${res.status ? ` (${res.status})` : ''}`);
            await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: pairRequests, error: res.error ?? null, nowMs: deps.nowMs });
            consecutiveRateLimits = res.error === 'rate_limited' ? consecutiveRateLimits + 1 : 0;
            if (consecutiveRateLimits >= 2) { s.stoppedBy = 'rate_limited'; break pairs; }
            if (res.error === 'quota_exhausted' || res.error === 'unauthorized') { s.stoppedBy = 'quota_or_auth'; break pairs; }
            continue pairs;
          }

          consecutiveRateLimits = 0;
          const fetched = res.postings.filter(p => !SPUN_PUBLISHERS.has(p.publisher ?? '')).map(normalizePosting);
          try {
            if (!await saveSearchPage(deps.db, key, fence, fetched, pairRequests, deps.nowMs)) continue pairs;
          } catch (err) {
            // Oversized pages are not silently truncated, and a failed checkpoint must not immediately repay.
            s.failed++;
            s.errors.push(`${key}: checkpoint ${err instanceof Error ? err.message : String(err)}`.slice(0, 300));
            await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: pairRequests, error: 'checkpoint_failed', nowMs: deps.nowMs });
            continue pairs;
          }
          postings = fetched;
          break;
        }
      }
      const mx = await mxForNormalized(postings, mxCache, deps.mx, deadline);
      const stored = await storeAll(deps.db, postings, deps.nowMs, mx, { key, fence }, s, key, holidays, deadline);
      const postingIds = [...new Set([...(claim.postingIds ?? []), ...stored.ids])];
      if (stored.stale) { s.errors.push(`${key}: lease lost — another worker owns this search`); continue; }
      if (stored.timedOut) {
        // Leave it 'partial' so a later run (new lease) finishes the remaining postings.
        await finishSearch(deps.db, key, fence, { state: 'partial', postingIds, pending: stored.pending, requests: 0, nowMs: deps.nowMs });
        s.stoppedBy = 'deadline';
        break;
      }
      s.fetched++;
      await finishSearch(deps.db, key, fence, {
        state: stored.partial ? 'partial' : 'complete', postingIds, pending: stored.pending, requests: 0, nowMs: deps.nowMs,
      });
    }
  };
  // A lane that throws must not leave the others writing after the run has ended.
  const ended = await Promise.allSettled(Array.from({ length: Math.max(1, deps.lanes ?? 1) }, lane));
  const broken = ended.find(one => one.status === 'rejected');
  if (broken) throw broken.reason;
  return s;
}

export interface TelegramChannelStats {
  /** Messages considered by the cursor this run (new ids plus bounded edit rechecks); kept pass the kind filter. */
  name: string; pages: number; messages: number; kept: number; newPostings: number; error?: string;
}
export interface TelegramCollectSummary {
  channels: number; messages: number; skippedOffTrack: number; postings: number; newPostings: number;
  byDisposition: Record<string, number>; errors: string[]; diagnostics: string[];
  perChannel: TelegramChannelStats[]; stoppedBy: 'deadline' | null;
}
/** General channels are filtered before normalization, MX lookups or any posting writes. */
export function keepTelegramMessage(text: string, kind: TelegramChannelKind): boolean {
  if (JOB_SEEKER.test(text)) return false;
  // Since #159 an ad that names nobody is shown, so an article in these channels («إيه الفرق بين…») would be shown as a job.
  // A line or two may be the caption of a job in a picture.
  if (kind !== 'general') return text.length < 200 || hasVacancyCue(text) || hasJobWord(text) || EGYPT_MOBILE.test(text) || text.includes('@');
  const firstLines = text.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 3).join('\n');
  const role = classifyRole(firstLines) ?? classifyRole(text);
  if (!role) return false;
  // The newer tracks' words («مبيعات», «تسويق») fill advice posts too («إزاي تزود مبيعات شركتك»): their
  // messages need a vacancy cue. Engineering and accounting keep the earlier rule (review, Dec 17).
  const track = SANAD_ROLES[role].track;
  return track === 'engineering' || track === 'accounting' || hasVacancyCue(text) || EGYPT_MOBILE.test(text);
}
// A bare «CV» is no cue («تعلم كتابة CV لمندوب مبيعات»); sending one is. A mobile number to call is.
const hasVacancyCue = phraseMatcher(['مطلوب', 'مطلوبه', 'مطلوبة', 'مطلوبين', 'نبحث عن', 'بنحتاج', 'محتاجين', 'وظيفه', 'وظيفة',
  'وظائف', 'فرصه عمل', 'فرصة عمل', 'فرص عمل', 'للتقديم', 'التقديم', 'للتواصل', 'ابعت السيره', 'ارسل السيره', 'أرسل السيرة',
  'ابعت cv', 'ارسل cv', 'ابعتلنا cv', 'send your cv', 'send cv', 'hiring', 'we are hiring', 'vacancy', 'vacancies',
  'job opening', 'apply', 'required', 'looking for', 'join our team']);
const hasJobWord = phraseMatcher(['خبره', 'خبرة', 'experience', 'cv', 'تعيين', 'توظيف', 'التوظيف', 'للعمل']);
/** «متاح للعمل بالموتوسيكل»: somebody looking for work, not an employer. */
const JOB_SEEKER = /^[^\p{L}]*(?:متاحة? للعمل|[أا]بحث عن (?:عمل|وظيفة|شغل|فرصة))/u;
const EGYPT_MOBILE = /(?:^|\D)(?:\+?20|0)1[0125]\d{8}(?!\d)/;

const remotePost = phraseMatcher(['remote', 'remotely', 'work from home', 'عن بعد', 'من المنزل', 'من البيت', 'اونلاين', 'online', 'freelance', 'فريلانس']);
/** A Telegram post as the pool stores it: a local channel's silence about the place is its own governorate. */
export function telegramPosting(raw: RawPosting, home?: Governorate): NormalizedPosting {
  const posting = normalizePosting(raw);
  return home && !remotePost(raw.description) ? { ...posting, place: placeFromChannel(posting.place, home) } : posting;
}

/** B7 — public, free, bounded multi-page intake into normalise → judge → merge. */
export async function collectTelegram(deps: {
  db: Firestore; nowMs: number; channels?: readonly (string | (Omit<TelegramChannel, 'enabled'> & { enabled?: boolean }))[]; fetchImpl?: typeof fetch; baseUrl?: string;
  holidays?: ReadonlySet<string>;
  env?: Record<string, string | undefined>;
  deadlineMs?: number; clock?: () => number; mx?: MxDeps;
  maxPages?: number; lookbackMs?: number; sleep?: (ms: number) => Promise<void>;
  alertDeps?: Omit<OpsAlertDeps, 'db'>;
  /** Channels read side by side (default 1). */
  lanes?: number;
}): Promise<TelegramCollectSummary> {
  const holidays = deps.holidays ?? await readSanadHolidays(deps.db);
  warnHolidayCoverage(deps.nowMs);
  const { fetchTelegramChannel, telegramMessageToPosting } = await import('../sources/telegram');
  const { readTelegramConfig } = await import('../sources/telegram-config');
  const channels = (deps.channels ?? (await readTelegramConfig(deps.db)).channels)
    .map(c => typeof c === 'string' ? { name: c, kind: 'engineering' as const, enabled: true } : c)
    .filter(c => c.enabled !== false);
  const clock = deps.clock ?? Date.now;
  const out: TelegramCollectSummary = { channels: channels.length, messages: 0, skippedOffTrack: 0, postings: 0, newPostings: 0,
    byDisposition: {}, errors: [], diagnostics: [], perChannel: [], stoppedBy: null };
  const mxCache = new Map<string, MxVerdict>();
  const queue = [...channels];
  const lane = async (): Promise<void> => {
    for (let next = queue.shift(); next && !out.stoppedBy; next = queue.shift()) {
      const { name: channel, kind, home } = next;
      if (deps.deadlineMs !== undefined && clock() > deps.deadlineMs - SAFETY_MS) { out.stoppedBy = 'deadline'; break; }
      const res = await fetchTelegramChannel(channel, { fetchImpl: deps.fetchImpl, baseUrl: deps.baseUrl,
        excludePhotoCandidates: (deps.env ?? process.env).SANAD_TG_OCR_ENABLED === 'true',
        nowMs: deps.nowMs, maxPages: deps.maxPages, lookbackMs: deps.lookbackMs, sleep: deps.sleep, deadlineMs: deps.deadlineMs, clock });
      if (!res.ok || !res.stoppedBy) await recordSourceRun({ db: deps.db, env: deps.env, ...deps.alertDeps }, {
        source: `telegram:${channel}`, nowMs: deps.nowMs, ok: res.ok, yielded: res.messages.length, zeroYieldAlert: false });
      const stats: TelegramChannelStats = { name: channel, pages: res.pages, messages: 0, kept: 0, newPostings: 0 };
      out.perChannel.push(stats);
      if (!res.ok) {
        stats.error = `${res.error}${res.status ? ` (${res.status})` : ''}`;
        out.errors.push(`${channel}: ${stats.error}`);
        sanadLog.warn('sources:telegram', 'Channel fetch failed', { channel, pages: res.pages });
      }
      if (res.diagnostic) out.diagnostics.push(`${channel}: ${res.diagnostic} (${res.status})`);
      if (res.stoppedBy) out.stoppedBy = 'deadline';
      if (!res.ok && !res.messages.length) continue;
      if (res.stoppedBy && !res.messages.length) break;
      const own = { postings: 0, newPostings: 0, byDisposition: {} as Record<string, number>, errors: [] as string[] };
      const settle = () => {
        stats.newPostings = own.newPostings; out.postings += own.postings; out.newPostings += own.newPostings; out.errors.push(...own.errors);
        for (const [disposition, n] of Object.entries(own.byDisposition)) out.byDisposition[disposition] = (out.byDisposition[disposition] ?? 0) + n;
      };
      try {
        const cursorRef = deps.db.doc(`${COL.telegramCursors}/${channel.toLowerCase()}`);
        const cursor = (await cursorRef.get()).data();
        const messages = res.messages;
        const lastId = typeof cursor?.lastId === 'number' ? cursor.lastId : 0;
        const oldMessages = messages.filter((m) => Number(m.id) <= lastId).sort((a, b) => Number(a.id) - Number(b.id));
        const offset = oldMessages.length ? (cursor?.recheckOffset ?? 0) % oldMessages.length : 0;
        // Revisit at most 10 existing messages per run, rotating through the fetched window so edits
        // are not permanently hidden behind a high-water mark. Failed/partial runs never advance it.
        const recheck = Array.from({ length: Math.min(10, oldMessages.length) }, (_, i) => oldMessages[(offset + i) % oldMessages.length]);
        const selected = [...messages.filter((m) => Number(m.id) > lastId), ...recheck];
        const kept = selected.filter(m => keepTelegramMessage(m.text, kind));
        stats.messages = selected.length;
        stats.kept = kept.length;
        out.messages += selected.length;
        out.skippedOffTrack += selected.length - kept.length;
        const raws = kept.map((m) => telegramPosting(telegramMessageToPosting(m, deps.nowMs), home));
        const deadline: Deadline = { deadlineMs: deps.deadlineMs, clock };
        const mx = await mxForNormalized(raws, mxCache, deps.mx, deadline);
        const stored = await storeAll(deps.db, raws, deps.nowMs, mx, undefined, own, channel, holidays, deadline).finally(settle);
        if (own.errors.length) stats.error = stats.error ?? 'store_failed';
        sanadLog.info('sources:telegram', 'Channel collected', { channel, pages: stats.pages, messages: stats.messages, kept: stats.kept, newPostings: stats.newPostings });
        if (stored.timedOut) { out.stoppedBy = 'deadline'; break; }
        if (res.ok && !stored.partial) await cursorRef.set({
          lastId: Math.max(lastId, ...messages.map((m) => Number(m.id))),
          recheckOffset: oldMessages.length ? (offset + recheck.length) % oldMessages.length : 0,
          updatedAt: new Date(deps.nowMs),
        });
      } catch {
        stats.error = stats.error ?? 'channel_storage_failed';
        out.errors.push(`${channel}: channel_storage_failed`);
        sanadLog.warn('sources:telegram', 'Channel storage failed', { channel, messages: stats.messages, kept: stats.kept });
      }
    }
  };
  // As in collectSeedRun: a lane that throws must not leave the others writing after the run has ended.
  const ended = await Promise.allSettled(Array.from({ length: Math.max(1, deps.lanes ?? 1) }, lane));
  const broken = ended.find(one => one.status === 'rejected');
  if (broken) throw broken.reason;
  return out;
}

/** The Ministry of Labour's list (#159): free and one request, so it is read whenever the channels are. */
export async function collectEgywork(deps: { db: Firestore; nowMs: number; holidays: ReadonlySet<string>; deadlineMs?: number; fetchImpl?: typeof fetch;
  env?: Record<string, string | undefined>; mx?: MxDeps; alertDeps?: Omit<OpsAlertDeps, 'db'> }): Promise<{ jobs: number; postings: number; newPostings: number; byDisposition: Record<string, number>; errors: string[] }> {
  const { fetchEgywork } = await import('../sources/egywork');
  const out = { jobs: 0, postings: 0, newPostings: 0, byDisposition: {} as Record<string, number>, errors: [] as string[] };
  const deadline: Deadline = { deadlineMs: deps.deadlineMs, clock: Date.now };
  if (pastDeadline(deadline, SAFETY_MS)) return { ...out, errors: ['deadline'] };
  const res = await fetchEgywork({ nowMs: deps.nowMs, fetchImpl: deps.fetchImpl });
  await recordSourceRun({ db: deps.db, env: deps.env, ...deps.alertDeps }, { source: 'egywork', nowMs: deps.nowMs, ok: res.ok, yielded: res.ok ? res.postings.length : 0 });
  if (!res.ok) return { ...out, errors: [res.error] };
  out.jobs = res.postings.length;
  const postings = res.postings.map(normalizePosting);
  const mx = await mxForNormalized(postings, new Map(), deps.mx, deadline);
  await storeAll(deps.db, postings, deps.nowMs, mx, undefined, out, 'egywork', deps.holidays, deadline);
  return out;
}
