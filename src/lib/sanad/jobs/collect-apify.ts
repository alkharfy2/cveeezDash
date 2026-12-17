import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh, type SanadRuntime } from '../config';
import { readSanadHolidays } from '../alloc/config';
import { sanadLog } from '../redact';
import { DEFAULT_CAPS, reserveBudget, settleBudget, type BudgetCaps } from '../budget/ledger';
import { APIFY_SITES, APIFY_TIMEOUT_MS, apifyCost, baytItemToPosting, runApifyActor, wuzzufItemToPosting } from '../sources/apify';
import { apifyTokens, keyId } from '../sources/keyring';
import { normalizePosting } from './normalize';
import { storeAll } from './collect';
import { SANAD_ROLE_IDS, SANAD_ROLES, type SanadRoleId } from './roles';

/** Broad accountant search covers its specialties; other queries fill distinct coverage gaps.
 * The original fifteen run first; the Dec 17, 2026 tracks follow with one query per high-demand role
 * (Wuzzuf's own counts that day: sales 1,816, customer service 1,333, warehouse 382, procurement 585). */
export const WUZZUF_QUERY_ROLE_IDS = [
  'acc_general', 'acc_audit', 'acc_financial_analyst', 'eng_civil', 'eng_mechanical',
  'eng_electrical', 'eng_architect', 'eng_qs', 'eng_qaqc', 'eng_hse', 'eng_agri', 'eng_telecom',
  'eng_interior', 'eng_automation', 'eng_industrial',
  'sales_rep', 'cs_agent', 'cs_telesales', 'sales_real_estate', 'sales_medical_rep', 'tech_software', 'tech_data',
  'mkt_digital', 'hr_specialist', 'adm_office', 'scm_procurement', 'scm_warehouse',
] as const satisfies readonly SanadRoleId[];
/** Today's Wuzzuf order: the engineering/accounting queries first, as listed; the newer tracks' queries start at
 * a different one each UTC day, so a run that hits its deadline does not skip the same tail every day. */
export function wuzzufQueryOrder(nowMs: number): SanadRoleId[] {
  const original = WUZZUF_QUERY_ROLE_IDS.filter(id => SANAD_ROLES[id].track === 'engineering' || SANAD_ROLES[id].track === 'accounting');
  const newer = WUZZUF_QUERY_ROLE_IDS.filter(id => !original.includes(id));
  const start = newer.length ? Math.floor(nowMs / 86_400_000) % newer.length : 0;
  return [...original, ...newer.slice(start), ...newer.slice(0, start)];
}

/** Bayt: every engineering and accounting role, then one broad search per newer track. Appended last so the
 * original roles keep the front of the batched run's item budget. */
export const BAYT_QUERY_ROLE_IDS: readonly SanadRoleId[] = [
  ...SANAD_ROLE_IDS.filter(id => SANAD_ROLES[id].track === 'engineering' || SANAD_ROLES[id].track === 'accounting'),
  'sales_rep', 'cs_agent', 'tech_software', 'tech_data', 'mkt_digital', 'hr_specialist', 'adm_office', 'scm_procurement',
];

type ApifyQuery = { site: 'wuzzuf'; roleId: SanadRoleId; query: string }
  | { site: 'bayt'; startUrls: { url: string }[] };

export type ApifyEnv = Record<string, string | undefined>;
export function apifyConfigured(env: ApifyEnv = process.env): boolean {
  return env.SANAD_APIFY_ENABLED?.trim().toLowerCase() === 'true' && apifyTokens(env).length > 0;
}
export function apifyCaps(env: ApifyEnv = process.env): BudgetCaps {
  const raw = env.SANAD_APIFY_MONTHLY_CAP_USD?.trim();
  const usd = raw ? Number(raw) : 4.5;
  // An invalid owner cap disables spending instead of silently widening it.
  const perToken = Number.isFinite(usd) && usd >= 0 && Number.isSafeInteger(Math.round(usd * 1_000_000)) ? Math.round(usd * 1_000_000) : 0;
  const tokens = apifyTokens(env);
  return { ...DEFAULT_CAPS.apify, total: perToken * Math.max(1, tokens.length), freePool: 0, anchorDay: 28,
    providerCaps: Object.fromEntries(tokens.map(token => [keyId(token), perToken])) };
}

export interface ApifySummary {
  runs: number; items: number; postings: number; newPostings: number; spentMicroUsd: number;
  capReached: boolean; errors: string[];
  tokens: { id: string; runs: number; state: 'ok' | 'rejected' | 'capped' | 'unused' }[];
  perQuery: (ApifyQuery & { items: number; newPostings: number; error?: string })[];
}
export interface ApifyCollectDeps {
  db: Firestore; nowMs: number; env?: ApifyEnv;
  /** Test overrides: Bayt total and Wuzzuf per-query item limits, respectively. */
  maxResults?: number; wuzzufMaxResults?: number;
  baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number;
  caps?: BudgetCaps; holidays?: ReadonlySet<string>; deadlineMs?: number; clock?: () => number;
  /** Test seams; production always checks the fresh global kill and the transactional paid ledger. */
  readRuntime?: () => Promise<SanadRuntime>;
  budget?: { reserve: typeof reserveBudget; settle: typeof settleBudget };
}

/** S10: Bayt search URLs come only from canonical titles, never customer text. */
export function baytStartUrls(): { url: string }[] {
  return BAYT_QUERY_ROLE_IDS.map(id => {
    const query = SANAD_ROLES[id].queryEn;
    const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return { url: `https://www.bayt.com/en/egypt/jobs/${slug}-jobs/` };
  });
}

/** Canonical Wuzzuf queries + one batched Bayt run; at most three actors, paid pool only. */
export async function collectApify(deps: ApifyCollectDeps): Promise<ApifySummary> {
  const env = deps.env ?? process.env;
  const tokens = apifyTokens(env);
  const s: ApifySummary = { runs: 0, items: 0, postings: 0, newPostings: 0, spentMicroUsd: 0, capReached: false, errors: [], perQuery: [],
    tokens: tokens.map(token => ({ id: keyId(token), runs: 0, state: 'unused' })) };
  if (!apifyConfigured(env)) return s;
  const readRuntime = deps.readRuntime ?? (() => readSanadRuntimeFresh(env, deps.db));
  if (!(await readRuntime()).enabled) return s;
  const configuredMax = env.SANAD_APIFY_MAX_RESULTS_PER_SITE?.trim();
  const baytMaxResults = deps.maxResults ?? (configuredMax ? Number(configuredMax) : 250);
  const configuredWuzzufMax = env.SANAD_APIFY_WUZZUF_MAX_PER_QUERY?.trim();
  const wuzzufMaxResults = deps.wuzzufMaxResults ?? (configuredWuzzufMax ? Number(configuredWuzzufMax) : 30);
  if (!Number.isSafeInteger(baytMaxResults) || baytMaxResults < 1 || baytMaxResults > 1000
    || !Number.isSafeInteger(wuzzufMaxResults) || wuzzufMaxResults < 1 || wuzzufMaxResults > 200) {
    s.errors.push('invalid_max_results'); return s;
  }
  const holidays = deps.holidays ?? await readSanadHolidays(deps.db);
  const clock = deps.clock ?? Date.now;
  const caps = { ...(deps.caps ?? apifyCaps(env)), freePool: 0, anchorDay: 28 };
  const budget = deps.budget ?? { reserve: reserveBudget, settle: settleBudget };
  // Wuzzuf ignores search URL queries, so each canonical title needs its own actor run. Bayt goes first:
  // one run covers every role, so a run that hits the deadline still has the broadest source (2026-11-29).
  const queue: ApifyQuery[] = [
    { site: 'bayt', startUrls: baytStartUrls() },
    ...wuzzufQueryOrder(deps.nowMs).map(roleId => ({ site: 'wuzzuf' as const, roleId, query: SANAD_ROLES[roleId].queryEn })),
  ];
  const runId = randomUUID();
  let next = 0, stopped = false, currentToken = 0;
  // All three workers share this monotonic pointer; an older in-flight result cannot revive a dead token.
  const retireToken = (index: number, state: 'rejected' | 'capped') => {
    s.tokens[index].state = state;
    while (currentToken < tokens.length && ['rejected', 'capped'].includes(s.tokens[currentToken].state)) currentToken++;
  };
  const stop = (reason: string) => { if (!stopped) s.errors.push(reason); stopped = true; };
  const atDeadline = () => deps.deadlineMs !== undefined && clock() >= deps.deadlineMs - 15_000;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (!stopped && next < queue.length) {
      if (atDeadline()) { stop('deadline'); break; }
      if (!(await readRuntime()).enabled) { stop('runtime_disabled'); break; }
      // Another worker may consume the last task while this one awaits the fresh runtime gate.
      if (stopped || next >= queue.length || atDeadline()) { if (atDeadline()) stop('deadline'); break; }
      const task = queue[next++];
      const { site } = task;
      const maxResults = site === 'wuzzuf' ? wuzzufMaxResults : baytMaxResults;
      const stats: ApifySummary['perQuery'][number] = { ...task, items: 0, newPostings: 0 };
      s.perQuery.push(stats);
      const label = task.site === 'wuzzuf' ? `${site}:${task.roleId}` : site;
      const error = (code: string) => { stats.error = code; s.errors.push(`${label}:${code}`); };
      const worstCase = apifyCost(site, maxResults);
      while (!stopped) {
        const tokenIndex = currentToken, tokenStats = s.tokens[tokenIndex];
        if (!tokenStats) { s.capReached = true; stop('token_rejected'); break; }
        const provider = tokenStats.id;
        const attemptId = `${runId}-${label}-${tokenIndex}`;
        const reservation = await budget.reserve(deps.db, { api: 'apify', pool: 'paid', amount: worstCase, attemptId, caps, nowMs: deps.nowMs, provider });
        // The ledger settles against the provider recorded on the reservation.
        const settle = (actual: number | null) => budget.settle(deps.db, { api: 'apify', period: reservation.period!, attemptId, actual });
        if (!reservation.ok) {
          if (reservation.reason === 'provider_cap') {
            retireToken(tokenIndex, 'capped');
            if (currentToken < tokens.length) continue;
            s.capReached = true;
          }
          s.capReached ||= reservation.reason === 'total_cap' || reservation.reason === 'api_off';
          error(`budget_${reservation.reason ?? 'denied'}`); stopped = true; break;
        }
        // Already reserved workers may finish when a peer hits the cap; a fresh kill still cancels them.
        if (atDeadline() || !(await readRuntime()).enabled) {
          if (!stopped) stop(atDeadline() ? 'deadline' : 'runtime_disabled');
          if (!await settle(0)) error('settle_failed');
          break;
        }
        // A peer may retire this token while this worker awaits its reservation/runtime read.
        if (tokenIndex !== currentToken) {
          if (!await settle(0)) error('settle_failed');
          continue;
        }
        // No incrementalMode: live-tested 2026-11-29, it makes Wuzzuf ignore maxResults (43 items for 10, 334 for 30).
        // Repeats are merged by the store's source id; maxTotalChargeUsd caps the bill at the reserved worst case.
        const input = task.site === 'wuzzuf'
          ? { query: task.query, country: 'EG', maxResults, includeDetails: false }
          : { startUrls: task.startUrls, country: 'EG', maxResults,
            includeDetails: true, datePosted: 'past-week', sortBy: 'date' };
        const result = await runApifyActor(APIFY_SITES[site].actor, input, {
          token: tokens[tokenIndex], baseUrl: deps.baseUrl, fetchImpl: deps.fetchImpl, maxChargeMicroUsd: worstCase, maxItems: maxResults,
          timeoutMs: Math.min(deps.timeoutMs ?? APIFY_TIMEOUT_MS, deps.deadlineMs === undefined ? Infinity : Math.max(1, deps.deadlineMs - clock() - 10_000)) });
        if (result.error === 'token_rejected' && !result.started) {
          if (!await settle(0)) error('settle_failed');
          retireToken(tokenIndex, 'rejected');
          if (currentToken < tokens.length) continue;
          s.capReached = true; error('token_rejected'); stopped = true; break;
        }
        s.runs++;
        tokenStats.runs++;
        tokenStats.state = 'ok';
        // Prefer the platform's last reported bill; otherwise retain the worst case on ambiguous failures.
        // Never trust the actor's own limit: keep at most maxResults items, and Apify stops billing at the worst case.
        if (result.items.length > maxResults) result.items = result.items.slice(0, maxResults);
        // Never record less than the items we kept imply; Apify's maxTotalChargeUsd bounds both at worstCase.
        const estimate = result.ok ? apifyCost(site, result.items.length) : 0;
        const actual = result.billingUnconfirmed ? worstCase : result.chargedMicroUsd !== undefined ? Math.min(Math.max(result.chargedMicroUsd, estimate), worstCase)
          : result.ok ? Math.min(estimate, worstCase) : null;
        if (result.billingUnconfirmed) sanadLog.warn('collect-apify', 'billing_unconfirmed', { runId: result.runId, site });
        if (!await settle(actual)) error('settle_failed');
        s.spentMicroUsd += actual ?? worstCase;
        s.items += result.items.length; stats.items = result.items.length;
        if (!result.ok) { error(result.error ?? 'actor_failed'); break; }
        if (result.runStatus && result.runStatus !== 'SUCCEEDED' && result.items.length === 0) {
          error(`run_${result.runStatus.toLowerCase()}`);
        }
        const mapper = site === 'wuzzuf' ? wuzzufItemToPosting : baytItemToPosting;
        const postings = result.items.flatMap(item => { const raw = mapper(item, deps.nowMs); return raw ? [normalizePosting(raw)] : []; });
        const stored = { postings: 0, newPostings: 0, byDisposition: {}, errors: [] as string[] };
        // Site-only normalization has no recipient, so the normal MX behavior is zero lookups.
        const outcome = await storeAll(deps.db, postings, deps.nowMs, {}, undefined, stored, label, holidays, { deadlineMs: deps.deadlineMs, clock });
        stats.newPostings = stored.newPostings; s.postings += stored.postings; s.newPostings += stored.newPostings;
        if (stored.errors.length) error('store_failed');
        if (outcome.timedOut) stop('deadline');
        break;
      }
    }
  }));
  return s;
}
