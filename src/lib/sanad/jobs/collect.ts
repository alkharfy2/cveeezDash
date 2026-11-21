/**
 * B3 daily refresh (dry): for each (role, city) pair, use today's cached search or run ONE budgeted
 * JSearch page, then normalise, judge (B6) and merge every posting into the pool (B5).
 *
 * Inert by itself — the cron route decides whether it may run (SANAD_ENABLED + SANAD_JOBS_COLLECT,
 * working days only). Public job data only; nothing is sent to anyone.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { reserveBudget, settleBudget, type BudgetCaps } from '../budget/ledger';
import { fetchJSearch } from '../sources/jsearch';
import { judgePosting, normalizePosting } from './normalize';
import { buildJSearchParams, PHASE_B_SEED, type SanadRoleId, type SanadSearchCityId, type SanadSearchWindow } from './roles';
import { claimSearch, finishSearch, searchKey, upsertJudgedPosting } from './store';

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
}

export interface CollectSummary {
  pairs: number;
  cached: number;
  busy: number;
  fetched: number;
  failed: number;
  budgetDenied: string | null;
  requests: number;
  postings: number;
  newPostings: number;
  byDisposition: Record<string, number>;
  errors: string[];
}

/**
 * B7 — read each allowlisted public Telegram channel once (free; no budget), keep messages from the last
 * 10 days, and run them through the same normalise → judge → merge path as search results.
 */
export async function collectTelegram(deps: {
  db: Firestore; nowMs: number; channels?: readonly string[]; fetchImpl?: typeof fetch; baseUrl?: string;
}): Promise<{ channels: number; messages: number; postings: number; newPostings: number; byDisposition: Record<string, number>; errors: string[] }> {
  const { DEFAULT_TELEGRAM_CHANNELS, fetchTelegramChannel, telegramMessageToPosting } = await import('../sources/telegram');
  const channels = deps.channels ?? DEFAULT_TELEGRAM_CHANNELS;
  const out = { channels: channels.length, messages: 0, postings: 0, newPostings: 0, byDisposition: {} as Record<string, number>, errors: [] as string[] };
  const oldest = deps.nowMs - 10 * 86_400_000;
  for (const channel of channels) {
    const res = await fetchTelegramChannel(channel, { fetchImpl: deps.fetchImpl, baseUrl: deps.baseUrl });
    if (!res.ok) { out.errors.push(`${channel}: ${res.error}${res.status ? ` (${res.status})` : ''}`); continue; }
    for (const m of res.messages) {
      if (m.postedAtMs !== null && m.postedAtMs < oldest) continue;
      out.messages++;
      try {
        const judged = judgePosting(normalizePosting(telegramMessageToPosting(m, deps.nowMs)), { nowMs: deps.nowMs });
        const up = await upsertJudgedPosting(deps.db, judged, deps.nowMs);
        out.postings++;
        if (up.isNewPosting) out.newPostings++;
        out.byDisposition[judged.check.disposition] = (out.byDisposition[judged.check.disposition] ?? 0) + 1;
      } catch (err) {
        out.errors.push(`${channel}/${m.id}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300));
      }
    }
  }
  return out;
}

export async function collectSeed(deps: CollectDeps): Promise<CollectSummary> {
  const seed = deps.seed ?? PHASE_B_SEED;
  const window = deps.window ?? 'today';
  const owner = deps.owner ?? `collect-${deps.nowMs}`;
  const ymd = businessYmd(deps.nowMs);
  const s: CollectSummary = {
    pairs: seed.length, cached: 0, busy: 0, fetched: 0, failed: 0, budgetDenied: null,
    requests: 0, postings: 0, newPostings: 0, byDisposition: {}, errors: [],
  };

  for (const { roleId, cityId } of seed) {
    const key = searchKey(roleId, cityId, window, ymd);
    const claim = await claimSearch(deps.db, key, owner, deps.nowMs);
    if (claim.status === 'cached') { s.cached++; continue; }
    if (claim.status === 'busy') { s.busy++; continue; }
    const fence = claim.fence!;

    const params = buildJSearchParams(roleId, cityId, window, 1);
    const attemptId = `${key}#${fence}`;
    const reserved = await reserveBudget(deps.db, {
      api: 'jsearch', pool: 'paid', amount: params.num_pages, attemptId, caps: deps.caps, nowMs: deps.nowMs,
    });
    if (!reserved.ok) {
      s.budgetDenied = reserved.reason ?? 'denied';
      await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: 0, error: `budget:${s.budgetDenied}`, nowMs: deps.nowMs });
      break; // the cap is reached — stop the whole run
    }

    const res = await fetchJSearch(params, { apiKey: deps.apiKey, baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl, nowMs: deps.nowMs });
    // Billed pages: known on success; ambiguous on failure → keep the whole reservation.
    await settleBudget(deps.db, { api: 'jsearch', period: reserved.period!, attemptId, actual: res.ok ? res.pagesRequested : null });
    s.requests += params.num_pages;
    if (!res.ok) {
      s.failed++;
      s.errors.push(`${key}: ${res.error}${res.status ? ` (${res.status})` : ''}`);
      await finishSearch(deps.db, key, fence, { state: 'failed', postingIds: [], requests: params.num_pages, error: res.error ?? null, nowMs: deps.nowMs });
      if (res.error === 'quota_exhausted' || res.error === 'unauthorized') break;
      continue;
    }

    const postingIds: string[] = [];
    let partial = false;
    for (const raw of res.postings) {
      try {
        const judged = judgePosting(normalizePosting(raw), { nowMs: deps.nowMs });
        const up = await upsertJudgedPosting(deps.db, judged, deps.nowMs);
        postingIds.push(up.postingId);
        s.postings++;
        if (up.isNewPosting) s.newPostings++;
        s.byDisposition[judged.check.disposition] = (s.byDisposition[judged.check.disposition] ?? 0) + 1;
      } catch (err) {
        partial = true;
        s.errors.push(`${key}: store ${err instanceof Error ? err.message : String(err)}`.slice(0, 300));
      }
    }
    s.fetched++;
    await finishSearch(deps.db, key, fence, {
      state: partial ? 'partial' : 'complete', postingIds, requests: params.num_pages, nowMs: deps.nowMs,
    });
  }
  return s;
}
