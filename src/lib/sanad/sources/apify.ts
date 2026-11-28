import type { RawPosting } from './types';
import { MAX_POST_CHARS } from '../jobs/parse';

/** Pay-per-event prices in integer micro-USD. Never share the free-preview pool. */
export const APIFY_SITES = {
  wuzzuf: { actor: 'blackfalcondata~wuzzuf-scraper', startMicroUsd: 5_000, itemMicroUsd: 1_000 },
  bayt: { actor: 'blackfalcondata~bayt-scraper', startMicroUsd: 500, itemMicroUsd: 990 },
} as const;
export type ApifySite = keyof typeof APIFY_SITES;
export const APIFY_TIMEOUT_MS = 120_000;
export const apifyCost = (site: ApifySite, items: number) => APIFY_SITES[site].startMicroUsd + items * APIFY_SITES[site].itemMicroUsd;

export interface ApifyResult {
  ok: boolean;
  items: unknown[];
  error?: 'invalid_request' | 'unauthorized' | 'rate_limited' | 'http_error' | 'bad_response' | 'timeout' | 'network';
  status?: number;
}

/** No retries or provider error bodies: errors cannot expose tokens or public posting text. */
export async function runApifyActor(actor: string, input: Record<string, unknown>, deps: {
  token: string; fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number;
  /** Apify's own hard ceiling for this run (pay-per-event). Live-tested 2026-11-29: the run stops charging there. */
  maxChargeMicroUsd?: number;
}): Promise<ApifyResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctrl = new AbortController();
  try {
    const timeoutMs = deps.timeoutMs ?? APIFY_TIMEOUT_MS;
    if (!deps.token.trim() || !/^[\w-]+~[\w-]+$/.test(actor) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return { ok: false, items: [], error: 'invalid_request' };
    }
    const url = new URL(`${(deps.baseUrl ?? 'https://api.apify.com').replace(/\/+$/, '')}/v2/acts/${actor}/run-sync-get-dataset-items`);
    // Injectable origins must not carry credentials or pre-existing query parameters.
    if (url.username || url.password || url.search || url.hash) return { ok: false, items: [], error: 'invalid_request' };
    url.searchParams.set('timeout', String(Math.max(1, Math.ceil(timeoutMs / 1000))));
    if (deps.maxChargeMicroUsd !== undefined) {
      if (!Number.isSafeInteger(deps.maxChargeMicroUsd) || deps.maxChargeMicroUsd <= 0) return { ok: false, items: [], error: 'invalid_request' };
      url.searchParams.set('maxTotalChargeUsd', (deps.maxChargeMicroUsd / 1_000_000).toFixed(6));
    }
    timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await (deps.fetchImpl ?? fetch)(url.toString(), {
      method: 'POST', headers: { Authorization: `Bearer ${deps.token.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input), signal: ctrl.signal, redirect: 'error',
    });
    if (!res.ok) return { ok: false, items: [], status: res.status,
      error: res.status === 401 || res.status === 403 ? 'unauthorized' : res.status === 429 ? 'rate_limited' : 'http_error' };
    const items: unknown = await res.json().catch(() => null);
    if (!Array.isArray(items)) return { ok: false, items: [], error: 'bad_response', status: res.status };
    return { ok: true, items, status: res.status };
  } catch {
    return { ok: false, items: [], error: ctrl.signal.aborted ? 'timeout' : 'network' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const str = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
const egypt = (s: string) => /^(?:eg|egy|egypt|egypt,? arab rep\.?|مصر)$/iu.test(s.trim());

function mapItem(item: unknown, observedAtMs: number, site: ApifySite): RawPosting | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const j = item as Record<string, unknown>;
  const id = str(j.jobId) ?? (typeof j.jobId === 'number' && Number.isFinite(j.jobId) ? String(j.jobId) : null);
  const title = str(j.title) ?? str(j.titleArabic);
  const location = str(j.location);
  const country = str(j.locationCountry) ?? str(j.country);
  // Country supplied explicitly takes precedence. Unknown country fails closed, including remote jobs.
  if (country ? !egypt(country) : !location || !egypt(location.split(',').pop()!)) return null;
  if (!id || !title) return null;
  const city = str(j.locationCity) ?? str(j.city);
  const locationText = [location, city && !location?.toLowerCase().includes(city.toLowerCase()) ? city : null].filter(Boolean).join(', ') || null;
  const date = str(j.postedAt);
  const postedAtMs = date ? Date.parse(date) : NaN;
  return {
    source: site, sourceJobId: id, observedAtMs, title,
    employerName: str(j.company), employerWebsite: null, publisher: site, locationText,
    description: (str(j.description) ?? str(j.descriptionArabic) ?? '').slice(0, MAX_POST_CHARS),
    ageLabel: null, postedAtMs: Number.isFinite(postedAtMs) ? postedAtMs : null,
    applyLink: str(j.applyUrl) ?? str(j.canonicalUrl) ?? str(j.url), applyOptions: [],
  };
}

export const wuzzufItemToPosting = (item: unknown, observedAtMs: number): RawPosting | null => mapItem(item, observedAtMs, 'wuzzuf');
export const baytItemToPosting = (item: unknown, observedAtMs: number): RawPosting | null => mapItem(item, observedAtMs, 'bayt');
