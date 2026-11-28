/**
 * B2 — JSearch connector (PLAN.md v1.4 B2; endpoint pinned 2026-11-21).
 *
 *   GET {base}/search-v2?query&country&date_posted&num_pages   header: x-api-key
 *   Each page (≤ 10 results) costs one request. The caller RESERVES `num_pages` in the budget ledger
 *   before calling and settles after (B0). Parameters come only from `buildJSearchParams` (S10).
 *
 * No retries here, ever: 429 / quota / HTTP errors are returned as results for the caller to record.
 * The key is never logged.
 */
import type { JSearchParams } from '../jobs/roles';
import type { RawPosting } from './types';
import { sanadLog } from '../redact';

export const JSEARCH_BASE_URL = 'https://api.openwebninja.com/jsearch';

export type JSearchError = 'rate_limited' | 'quota_exhausted' | 'unauthorized' | 'http_error' | 'network' | 'timeout' | 'bad_response';

export interface JSearchResult {
  ok: boolean;
  postings: RawPosting[];
  error?: JSearchError;
  status?: number;
  diagnostic?: { category: 'invalid_json' | 'unexpected_shape' | 'empty_jobs' | 'unmappable_jobs'; keys: string[]; items: number; postings: number };
  /** Pages billed by the provider for this call (= requested pages on success; unknown on failure). */
  pagesRequested: number;
}

export interface JSearchDeps {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  timeoutMs?: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

// Bound both log volume and retained signatures; never include provider values or nested keys.
const reportedShapes = new Set<string>();
function diagnoseResponse(category: NonNullable<JSearchResult['diagnostic']>['category'], body: unknown, status: number, items = 0): NonNullable<JSearchResult['diagnostic']> {
  const keys = body && typeof body === 'object' && !Array.isArray(body)
    ? Object.keys(body).filter(k => /^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(k)).sort().slice(0, 12) : [];
  const diagnostic = { category, keys, items, postings: 0 };
  const signature = JSON.stringify([category, status, keys]);
  if (!reportedShapes.has(signature) && reportedShapes.size < 32) {
    reportedShapes.add(signature);
    sanadLog.warn('sources:jsearch', 'Response parse diagnostic', { status, ...diagnostic });
  }
  return diagnostic;
}

/** One JSearch job → RawPosting. Null when it lacks an id, a title or a description. */
export function mapJSearchJob(job: unknown, observedAtMs: number): RawPosting | null {
  if (!job || typeof job !== 'object') return null;
  const j = job as Record<string, unknown>;
  const id = str(j.job_id);
  const title = str(j.job_title);
  const description = typeof j.job_description === 'string' ? j.job_description : null;
  if (!id || !title || !description) return null;
  const ts = typeof j.job_posted_at_timestamp === 'number' && Number.isFinite(j.job_posted_at_timestamp) ? j.job_posted_at_timestamp * 1000 : null;
  const options = Array.isArray(j.apply_options)
    ? (j.apply_options as unknown[]).flatMap((o) => {
        const r = o as Record<string, unknown>;
        const url = str(r?.apply_link);
        return url ? [{ publisher: str(r.publisher), url }] : [];
      })
    : [];
  return {
    source: 'jsearch',
    sourceJobId: id,
    observedAtMs,
    title,
    employerName: str(j.employer_name),
    employerWebsite: str(j.employer_website),
    publisher: str(j.job_publisher),
    locationText: str(j.job_location) ?? str(j.job_city),
    description,
    ageLabel: str(j.job_posted_at),
    postedAtMs: ts,
    applyOptions: options,
    applyLink: str(j.job_apply_link),
  };
}

/**
 * Remaining requests in the CURRENT provider period, from the account's /usage endpoint (free; it does
 * not consume quota). The provider is the truth for its own period — it also knows about requests made
 * outside this ledger, like the 2026-11-21 spike (review P9). Null when it can't be read.
 */
export async function fetchJSearchUsage(deps: JSearchDeps): Promise<{ remaining: number; periodEnd: string | null } | null> {
  const base = (deps.baseUrl ?? JSEARCH_BASE_URL).replace(/\/+$/, '').replace(/\/jsearch$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 15_000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${base}/usage?api_id=jsearch`, { headers: { 'x-api-key': deps.apiKey }, signal: ctrl.signal });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { data?: { period_end?: string; quotas?: { name?: string; remaining?: unknown }[] } } | null;
    const q = body?.data?.quotas?.find((x) => /request/i.test(String(x?.name ?? '')));
    const remaining = typeof q?.remaining === 'number' && Number.isFinite(q.remaining) ? q.remaining : null;
    return remaining === null ? null : { remaining, periodEnd: body?.data?.period_end ?? null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJSearch(params: JSearchParams, deps: JSearchDeps): Promise<JSearchResult> {
  const base = (deps.baseUrl ?? JSEARCH_BASE_URL).replace(/\/+$/, '');
  const url = new URL(`${base}/search-v2`);
  url.searchParams.set('query', params.query);
  url.searchParams.set('country', params.country);
  url.searchParams.set('date_posted', params.date_posted);
  url.searchParams.set('num_pages', String(params.num_pages));
  const doFetch = deps.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 20_000);
  const fail = (error: JSearchError, status?: number): JSearchResult => ({ ok: false, postings: [], error, status, pagesRequested: params.num_pages });
  try {
    const res = await doFetch(url, { headers: { 'x-api-key': deps.apiKey, accept: 'application/json' }, signal: ctrl.signal });
    if (res.status === 401 || res.status === 403) return fail('unauthorized', res.status);
    if (res.status === 429) {
      const text = await res.text().catch(() => '');
      return fail(/quota|limit exceeded|exceeded/i.test(text) ? 'quota_exhausted' : 'rate_limited', 429);
    }
    if (!res.ok) return fail('http_error', res.status);
    let body: unknown;
    try { body = await res.json(); }
    catch {
      return { ...fail('bad_response', res.status), diagnostic: diagnoseResponse('invalid_json', null, res.status) };
    }
    const jobs = (body as { data?: { jobs?: unknown[] } } | null)?.data?.jobs;
    if (!Array.isArray(jobs)) return { ...fail('bad_response', res.status), diagnostic: diagnoseResponse('unexpected_shape', body, res.status) };
    const observedAtMs = deps.nowMs ?? Date.now();
    const postings = jobs.map((j) => mapJSearchJob(j, observedAtMs)).filter((p): p is RawPosting => p !== null);
    const diagnostic = postings.length ? undefined : diagnoseResponse(jobs.length ? 'unmappable_jobs' : 'empty_jobs', body, res.status, jobs.length);
    return { ok: true, postings, status: res.status, pagesRequested: params.num_pages, ...(diagnostic ? { diagnostic } : {}) };
  } catch {
    return fail(ctrl.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}
