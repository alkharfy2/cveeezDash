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
import { reserveBudget, settleBudget, type BudgetCaps, type BudgetPool } from '../budget/ledger';
import { fetchJSearch, fetchJSearchUsage } from '../sources/jsearch';
import type { RawPosting } from '../sources/types';
import { checkMx, type MxDeps } from './verify';
import { mxVerdict, normalizePosting, type MxVerdict } from './normalize';
import { buildJSearchParams, PHASE_B_SEED, type SanadRoleId, type SanadSearchCityId, type SanadSearchWindow } from './roles';
import { claimSearch, finishSearch, searchKey, StaleLeaseError, upsertPosting } from './store';

export interface CollectDeps {
  db: Firestore;
  nowMs: number;
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  seed?: readonly { roleId: SanadRoleId; cityId: SanadSearchCityId }[];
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
}

export interface CollectSummary {
  pairs: number;
  cached: number;
  busy: number;
  fetched: number;
  failed: number;
  budgetDenied: string | null;
  stoppedBy: 'deadline' | 'provider_quota' | 'provider_quota_unknown' | 'budget' | 'quota_or_auth' | null;
  providerRemaining: number | null;
  requests: number;
  postings: number;
  newPostings: number;
  byDisposition: Record<string, number>;
  errors: string[];
}

const SAFETY_MS = 30_000;

type Deadline = { deadlineMs?: number; clock: () => number };
/** Inside a batch, stop with this much time left — each step (MX ≤ 5 s, one transaction) is short. */
const STEP_MARGIN_MS = 10_000;
const pastDeadline = (d: Deadline, margin: number) => d.deadlineMs !== undefined && d.clock() > d.deadlineMs - margin;

/** MX verdicts for the apply domains of these postings, one lookup per domain per run. */
export async function mxForPostings(raws: readonly RawPosting[], cache: Map<string, MxVerdict>, deps?: MxDeps, deadline?: Deadline): Promise<Record<string, MxVerdict>> {
  for (const raw of raws) {
    if (deadline && pastDeadline(deadline, STEP_MARGIN_MS)) break; // unknown MX → never auto, which is safe
    const email = normalizePosting(raw).recipient.applyEmail;
    if (!email) continue;
    const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
    if (cache.has(domain)) continue;
    const r = await checkMx(domain, deps).catch(() => null);
    cache.set(domain, mxVerdict(r?.reason));
  }
  return Object.fromEntries(cache);
}

async function storeAll(
  db: Firestore, raws: readonly RawPosting[], nowMs: number, mx: Record<string, MxVerdict>,
  fence: { key: string; fence: number } | undefined, s: { postings: number; newPostings: number; byDisposition: Record<string, number>; errors: string[] },
  label: string, deadline?: Deadline,
): Promise<{ ids: string[]; partial: boolean; stale: boolean; timedOut: boolean }> {
  const ids: string[] = [];
  let partial = false;
  for (const raw of raws) {
    if (deadline && pastDeadline(deadline, STEP_MARGIN_MS)) return { ids, partial: true, stale: false, timedOut: true };
    try {
      const up = await upsertPosting(db, normalizePosting(raw), { nowMs, mx, fence });
      ids.push(up.postingId);
      if (up.skipped) continue;
      s.postings++;
      if (up.isNewPosting) s.newPostings++;
      const d = up.judged.check.disposition;
      s.byDisposition[d] = (s.byDisposition[d] ?? 0) + 1;
    } catch (err) {
      if (err instanceof StaleLeaseError) return { ids, partial: true, stale: true, timedOut: false };
      partial = true;
      s.errors.push(`${label}: store ${err instanceof Error ? err.message : String(err)}`.slice(0, 300));
    }
  }
  return { ids, partial, stale: false, timedOut: false };
}

export async function collectSeed(deps: CollectDeps): Promise<CollectSummary> {
  const seed = deps.seed ?? PHASE_B_SEED;
  const window = deps.window ?? 'today';
  const owner = deps.owner ?? `collect-${deps.nowMs}`;
  const clock = deps.clock ?? Date.now;
  const ymd = businessYmd(deps.nowMs);
  const mxCache = new Map<string, MxVerdict>();
  const s: CollectSummary = {
    pairs: seed.length, cached: 0, busy: 0, fetched: 0, failed: 0, budgetDenied: null, stoppedBy: null,
    providerRemaining: null, requests: 0, postings: 0, newPostings: 0, byDisposition: {}, errors: [],
  };

  if (deps.checkProviderQuota !== false) {
    const usage = await fetchJSearchUsage({ apiKey: deps.apiKey, baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl });
    // Fail closed: without the provider's own count we don't know what is left this period (B2-P9).
    if (!usage) { s.stoppedBy = 'provider_quota_unknown'; return s; }
    s.providerRemaining = usage.remaining;
  }
  const deadline: Deadline = { deadlineMs: deps.deadlineMs, clock };

  for (const { roleId, cityId } of seed) {
    if (deps.deadlineMs !== undefined && clock() > deps.deadlineMs - SAFETY_MS) { s.stoppedBy = 'deadline'; break; }
    if (s.providerRemaining !== null && s.requests >= s.providerRemaining) { s.stoppedBy = 'provider_quota'; break; }

    const key = searchKey(roleId, cityId, window, ymd);
    const claim = await claimSearch(deps.db, key, owner, deps.nowMs);
    if (claim.status === 'cached') { s.cached++; continue; }
    if (claim.status === 'busy') { s.busy++; continue; }
    const fence = claim.fence!;

    const params = buildJSearchParams(roleId, cityId, window, 1);
    const attemptId = `${key}#${fence}`;
    const reserved = await reserveBudget(deps.db, {
      api: 'jsearch', pool: deps.pool ?? 'paid', amount: params.num_pages, attemptId, caps: deps.caps, nowMs: deps.nowMs,
    });
    if (!reserved.ok) {
      s.budgetDenied = reserved.reason ?? 'denied';
      s.stoppedBy = 'budget';
      await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: 0, error: `budget:${s.budgetDenied}`, nowMs: deps.nowMs });
      break;
    }

    const res = await fetchJSearch(params, { apiKey: deps.apiKey, baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl, nowMs: deps.nowMs });
    // Billed pages: known on success; ambiguous on failure → keep the whole reservation.
    await settleBudget(deps.db, { api: 'jsearch', period: reserved.period!, attemptId, actual: res.ok ? res.pagesRequested : null });
    s.requests += params.num_pages;
    if (!res.ok) {
      s.failed++;
      s.errors.push(`${key}: ${res.error}${res.status ? ` (${res.status})` : ''}`);
      await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: params.num_pages, error: res.error ?? null, nowMs: deps.nowMs });
      if (res.error === 'quota_exhausted' || res.error === 'unauthorized') { s.stoppedBy = 'quota_or_auth'; break; }
      continue;
    }

    const mx = await mxForPostings(res.postings, mxCache, deps.mx, deadline);
    const stored = await storeAll(deps.db, res.postings, deps.nowMs, mx, { key, fence }, s, key, deadline);
    if (stored.stale) { s.errors.push(`${key}: lease lost — another worker owns this search`); continue; }
    if (stored.timedOut) {
      // Leave it 'partial' so a later run (new lease) finishes the remaining postings.
      await finishSearch(deps.db, key, fence, { state: 'partial', postingIds: stored.ids, requests: params.num_pages, nowMs: deps.nowMs });
      s.stoppedBy = 'deadline';
      break;
    }
    s.fetched++;
    await finishSearch(deps.db, key, fence, {
      state: stored.partial ? 'partial' : 'complete', postingIds: stored.ids, requests: params.num_pages, nowMs: deps.nowMs,
    });
  }
  return s;
}

/**
 * B7 — read each allowlisted public Telegram channel once (free; no budget), keep messages from the last
 * 10 days, and run them through the same normalise → judge → merge path as search results.
 */
export async function collectTelegram(deps: {
  db: Firestore; nowMs: number; channels?: readonly string[]; fetchImpl?: typeof fetch; baseUrl?: string;
  deadlineMs?: number; clock?: () => number; mx?: MxDeps;
}): Promise<{ channels: number; messages: number; postings: number; newPostings: number; byDisposition: Record<string, number>; errors: string[]; stoppedBy: 'deadline' | null }> {
  const { DEFAULT_TELEGRAM_CHANNELS, fetchTelegramChannel, telegramMessageToPosting } = await import('../sources/telegram');
  const channels = deps.channels ?? DEFAULT_TELEGRAM_CHANNELS;
  const clock = deps.clock ?? Date.now;
  const out = { channels: channels.length, messages: 0, postings: 0, newPostings: 0, byDisposition: {} as Record<string, number>, errors: [] as string[], stoppedBy: null as 'deadline' | null };
  const oldest = deps.nowMs - 10 * 86_400_000;
  const mxCache = new Map<string, MxVerdict>();
  for (const channel of channels) {
    if (deps.deadlineMs !== undefined && clock() > deps.deadlineMs - SAFETY_MS) { out.stoppedBy = 'deadline'; break; }
    const res = await fetchTelegramChannel(channel, { fetchImpl: deps.fetchImpl, baseUrl: deps.baseUrl });
    if (!res.ok) { out.errors.push(`${channel}: ${res.error}${res.status ? ` (${res.status})` : ''}`); continue; }
    const raws = res.messages.filter((m) => m.postedAtMs === null || m.postedAtMs >= oldest).map((m) => telegramMessageToPosting(m, deps.nowMs));
    out.messages += raws.length;
    const deadline: Deadline = { deadlineMs: deps.deadlineMs, clock };
    const mx = await mxForPostings(raws, mxCache, deps.mx, deadline);
    const stored = await storeAll(deps.db, raws, deps.nowMs, mx, undefined, out, channel, deadline);
    if (stored.timedOut) { out.stoppedBy = 'deadline'; break; }
  }
  return out;
}
