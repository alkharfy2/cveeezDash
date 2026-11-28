import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh, type SanadRuntime } from '../config';
import { readSanadHolidays } from '../alloc/config';
import { DEFAULT_CAPS, reserveBudget, settleBudget, type BudgetCaps } from '../budget/ledger';
import { APIFY_SITES, APIFY_TIMEOUT_MS, apifyCost, baytItemToPosting, runApifyActor, wuzzufItemToPosting, type ApifySite } from '../sources/apify';
import { normalizePosting } from './normalize';
import { storeAll } from './collect';
import { SANAD_ROLE_IDS, SANAD_ROLES, type SanadRoleId } from './roles';

export type ApifyEnv = Record<string, string | undefined>;
export function apifyConfigured(env: ApifyEnv = process.env): boolean {
  return env.SANAD_APIFY_ENABLED?.trim().toLowerCase() === 'true' && Boolean(env.SANAD_APIFY_TOKEN?.trim());
}
export function apifyCaps(env: ApifyEnv = process.env): BudgetCaps {
  const raw = env.SANAD_APIFY_MONTHLY_CAP_USD?.trim();
  const usd = raw ? Number(raw) : 4.5;
  // An invalid owner cap disables spending instead of silently widening it.
  const total = Number.isFinite(usd) && usd >= 0 && Number.isSafeInteger(Math.round(usd * 1_000_000)) ? Math.round(usd * 1_000_000) : 0;
  return { ...DEFAULT_CAPS.apify, total, freePool: 0, anchorDay: 28 };
}

export interface ApifySummary {
  runs: number; items: number; postings: number; newPostings: number; spentMicroUsd: number;
  capReached: boolean; errors: string[];
  perQuery: { site: ApifySite; roleId: SanadRoleId; items: number; newPostings: number; error?: string }[];
}
export interface ApifyCollectDeps {
  db: Firestore; nowMs: number; env?: ApifyEnv; maxResults?: number;
  baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number;
  caps?: BudgetCaps; holidays?: ReadonlySet<string>; deadlineMs?: number; clock?: () => number;
  /** Test seams; production always checks the fresh global kill and the transactional paid ledger. */
  readRuntime?: () => Promise<SanadRuntime>;
  budget?: { reserve: typeof reserveBudget; settle: typeof settleBudget };
}

/** All ten canonical queries × two boards; bounded to three in-flight actors, paid pool only. */
export async function collectApify(deps: ApifyCollectDeps): Promise<ApifySummary> {
  const s: ApifySummary = { runs: 0, items: 0, postings: 0, newPostings: 0, spentMicroUsd: 0, capReached: false, errors: [], perQuery: [] };
  const env = deps.env ?? process.env;
  if (!apifyConfigured(env)) return s;
  const readRuntime = deps.readRuntime ?? (() => readSanadRuntimeFresh(env, deps.db));
  if (!(await readRuntime()).enabled) return s;
  const maxResults = deps.maxResults ?? 40;
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 1000) { s.errors.push('invalid_max_results'); return s; }
  const holidays = deps.holidays ?? await readSanadHolidays(deps.db);
  const clock = deps.clock ?? Date.now;
  const caps = { ...(deps.caps ?? apifyCaps(env)), freePool: 0, anchorDay: 28 };
  const budget = deps.budget ?? { reserve: reserveBudget, settle: settleBudget };
  const queue = SANAD_ROLE_IDS.flatMap(roleId => (['wuzzuf', 'bayt'] as const).map(site => ({ site, roleId })));
  const runId = randomUUID();
  let next = 0, stopped = false;
  const stop = (reason: string) => { if (!stopped) s.errors.push(reason); stopped = true; };
  const atDeadline = () => deps.deadlineMs !== undefined && clock() >= deps.deadlineMs - 15_000;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (!stopped && next < queue.length) {
      if (atDeadline()) { stop('deadline'); break; }
      if (!(await readRuntime()).enabled) { stop('runtime_disabled'); break; }
      if (stopped || atDeadline()) { if (atDeadline()) stop('deadline'); break; }
      const { site, roleId } = queue[next++];
      const stats: ApifySummary['perQuery'][number] = { site, roleId, items: 0, newPostings: 0 };
      s.perQuery.push(stats);
      const label = `${site}:${roleId}`;
      const error = (code: string) => { stats.error = code; s.errors.push(`${label}:${code}`); };
      const attemptId = `${runId}-${site}-${roleId}`;
      const worstCase = apifyCost(site, maxResults);
      const reservation = await budget.reserve(deps.db, { api: 'apify', pool: 'paid', amount: worstCase, attemptId, caps, nowMs: deps.nowMs });
      if (!reservation.ok) {
        s.capReached ||= reservation.reason === 'total_cap' || reservation.reason === 'api_off';
        error(`budget_${reservation.reason ?? 'denied'}`); stopped = true; break;
      }
      // Already reserved workers may finish when a peer hits the cap; a fresh kill still cancels them.
      if (atDeadline() || !(await readRuntime()).enabled) {
        if (!stopped) stop(atDeadline() ? 'deadline' : 'runtime_disabled');
        if (!await budget.settle(deps.db, { api: 'apify', period: reservation.period!, attemptId, actual: 0 })) error('settle_failed');
        break;
      }
      s.runs++;
      const result = await runApifyActor(APIFY_SITES[site].actor, {
        query: SANAD_ROLES[roleId].queryEn, country: 'EG', maxResults, incrementalMode: true,
        includeDetails: site === 'bayt', ...(site === 'bayt' ? { datePosted: 'past-week', sortBy: 'date' } : {}),
      }, { token: env.SANAD_APIFY_TOKEN!, baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl,
        timeoutMs: Math.min(deps.timeoutMs ?? APIFY_TIMEOUT_MS, deps.deadlineMs === undefined ? Infinity : Math.max(1, deps.deadlineMs - clock() - 10_000)) });
      // On timeout/HTTP/shape failure the bill is unknown: retain the worst-case charge, no retries.
      const actual = result.ok ? apifyCost(site, result.items.length) : null;
      if (!await budget.settle(deps.db, { api: 'apify', period: reservation.period!, attemptId, actual })) error('settle_failed');
      s.spentMicroUsd += actual ?? worstCase;
      s.items += result.items.length; stats.items = result.items.length;
      if (!result.ok) { error(result.error ?? 'actor_failed'); continue; }
      const mapper = site === 'wuzzuf' ? wuzzufItemToPosting : baytItemToPosting;
      const postings = result.items.flatMap(item => { const raw = mapper(item, deps.nowMs); return raw ? [normalizePosting(raw)] : []; });
      const stored = { postings: 0, newPostings: 0, byDisposition: {}, errors: [] as string[] };
      // Site-only normalization has no recipient, so the normal MX behavior is zero lookups.
      const outcome = await storeAll(deps.db, postings, deps.nowMs, {}, undefined, stored, label, holidays, { deadlineMs: deps.deadlineMs, clock });
      stats.newPostings = stored.newPostings; s.postings += stored.postings; s.newPostings += stored.newPostings;
      if (stored.errors.length) error('store_failed');
      if (outcome.timedOut) stop('deadline');
    }
  }));
  return s;
}
