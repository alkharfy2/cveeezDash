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
  started: boolean;
  items: unknown[];
  error?: 'token_rejected' | 'invalid_request' | 'unauthorized' | 'rate_limited' | 'http_error' | 'bad_response' | 'timeout' | 'network';
  status?: number;
  runStatus?: string;
  chargedMicroUsd?: number;
  billingUnconfirmed?: boolean;
  runId?: string;
}

/** No retries or provider error bodies: errors cannot expose tokens or public posting text. */
export async function runApifyActor(actor: string, input: Record<string, unknown>, deps: {
  token: string; fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number;
  /** Apify's own hard ceiling for this run (pay-per-event). Live-tested 2026-11-29: the run stops charging there. */
  maxChargeMicroUsd?: number;
  /** Bound the dataset read independently of the actor's own maxResults input. */
  maxItems?: number;
}): Promise<ApifyResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ctrl = new AbortController();
  let run: { id: string; status: string; defaultDatasetId: string; usageTotalUsd?: number } | undefined;
  let started = false, billingUnconfirmed = false;
  const metadata = () => ({ started, runStatus: run?.status, runId: run?.id,
    ...(billingUnconfirmed ? { billingUnconfirmed: true } : {}),
    ...(typeof run?.usageTotalUsd === 'number' && Number.isFinite(run.usageTotalUsd) && run.usageTotalUsd >= 0
      ? { chargedMicroUsd: Math.round(run.usageTotalUsd * 1_000_000) } : {}) });
  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    ctrl = new AbortController();
    if (ms <= 0) ctrl.abort();
    else timer = setTimeout(() => ctrl.abort(), ms);
  };
  try {
    const timeoutMs = deps.timeoutMs ?? APIFY_TIMEOUT_MS;
    if (!deps.token.trim() || !/^[\w-]+~[\w-]+$/.test(actor) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return { ok: false, started, items: [], error: 'invalid_request' };
    }
    const base = (deps.baseUrl ?? 'https://api.apify.com').replace(/\/+$/, '');
    const url = new URL(`${base}/v2/acts/${actor}/runs`);
    // Injectable origins must not carry credentials or pre-existing query parameters.
    if (url.username || url.password || url.search || url.hash) return { ok: false, started, items: [], error: 'invalid_request' };
    if (deps.maxItems !== undefined && (!Number.isSafeInteger(deps.maxItems) || deps.maxItems <= 0)) {
      return { ok: false, started, items: [], error: 'invalid_request' };
    }
    url.searchParams.set('timeout', String(Math.max(1, Math.ceil(timeoutMs / 1000))));
    if (deps.maxChargeMicroUsd !== undefined) {
      if (!Number.isSafeInteger(deps.maxChargeMicroUsd) || deps.maxChargeMicroUsd <= 0) return { ok: false, started, items: [], error: 'invalid_request' };
      url.searchParams.set('maxTotalChargeUsd', (deps.maxChargeMicroUsd / 1_000_000).toFixed(6));
    }
    const deadline = Date.now() + timeoutMs;
    const reserveMs = Math.min(10_000, timeoutMs / 2);
    const remaining = () => Math.max(0, deadline - Date.now());
    // Server-side waits end before the dataset-read reserve, so the client abort rarely fires mid-wait.
    const waitSeconds = () => String(Math.max(1, Math.min(60, Math.floor((remaining() - reserveMs) / 1000))));
    url.searchParams.set('waitForFinish', waitSeconds());
    const headers = { Authorization: `Bearer ${deps.token.trim()}`, 'Content-Type': 'application/json' };
    const request = (target: URL, init: RequestInit = {}) => (deps.fetchImpl ?? fetch)(target.toString(), {
      ...init, headers, signal: ctrl.signal, redirect: 'error',
    });
    const httpError = (res: Response): ApifyResult => ({ ok: false, items: [], ...metadata(), status: res.status,
      error: res.status === 401 || res.status === 403 ? 'unauthorized' : res.status === 429 ? 'rate_limited' : 'http_error' });
    const readJson = (res: Response) => res.json().catch(error => {
      if (ctrl.signal.aborted) throw error;
      return null;
    });
    const readRun = async (res: Response) => {
      const body = await readJson(res);
      const data = body?.data;
      const validId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9]{1,64}$/.test(id);
      if (validId(data?.id)) started = true;
      if (!data || !validId(data.id) || !validId(data.defaultDatasetId)
        || !['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING', 'SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(data.status)) return false;
      run = { id: data.id, status: data.status, defaultDatasetId: data.defaultDatasetId, usageTotalUsd: data.usageTotalUsd };
      return true;
    };
    const terminal = () => ['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(run!.status);
    arm(remaining());
    const res = await request(url, {
      method: 'POST', body: JSON.stringify(input),
    });
    if ([401, 402, 403].includes(res.status)) return { ok: false, started: false, items: [], error: 'token_rejected', status: res.status };
    if (!res.ok) return httpError(res);
    if (!await readRun(res)) return { ok: false, started, items: [], error: 'bad_response', status: res.status };
    while (!terminal() && remaining() > reserveMs) {
      arm(remaining() - reserveMs);
      const pollUrl = new URL(`${base}/v2/actor-runs/${run!.id}`);
      pollUrl.searchParams.set('waitForFinish', waitSeconds());
      try {
        const poll = await request(pollUrl);
        if (!poll.ok) break; // salvage below: the dataset read reports auth/HTTP failures itself
        // Review round 2, S2#18: a malformed poll is not terminal billing; abort/reconcile like any lost poll.
        if (!await readRun(poll)) break;
      } catch {
        // Once a run exists, salvage its paid dataset even when polling loses the connection.
        break;
      }
    }
    if (!terminal()) {
      // Bound abort separately so it cannot consume the entire dataset-read reserve.
      arm(Math.min(1_000, remaining() / 4));
      try {
        const abort = await request(new URL(`${base}/v2/actor-runs/${run!.id}/abort`), { method: 'POST' });
        billingUnconfirmed = !abort.ok;
      } catch { billingUnconfirmed = true; }
      if (!billingUnconfirmed) run!.status = 'ABORTED';
      // A mid-run bill is stale: use item count only for confirmed aborts, otherwise retain the reservation.
      run!.usageTotalUsd = undefined;
    }
    arm(Math.min(10_000, remaining()));
    const datasetUrl = new URL(`${base}/v2/datasets/${run!.defaultDatasetId}/items`);
    datasetUrl.searchParams.set('clean', 'true');
    datasetUrl.searchParams.set('format', 'json');
    if (deps.maxItems !== undefined) datasetUrl.searchParams.set('limit', String(deps.maxItems));
    const dataset = await request(datasetUrl);
    if (!dataset.ok) return httpError(dataset);
    const items: unknown = await readJson(dataset);
    if (!Array.isArray(items)) return { ok: false, items: [], ...metadata(), error: 'bad_response', status: dataset.status };
    return { ok: true, items, ...metadata(), status: dataset.status };
  } catch {
    return { ok: false, items: [], ...metadata(), error: ctrl.signal.aborted ? 'timeout' : 'network' };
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
    description: (str(j.description) ?? str(j.descriptionArabic) ?? '').slice(0, MAX_POST_CHARS * 4),
    ageLabel: null, postedAtMs: Number.isFinite(postedAtMs) ? postedAtMs : null,
    applyLink: str(j.applyUrl) ?? str(j.canonicalUrl) ?? str(j.url), applyOptions: [],
  };
}

export const wuzzufItemToPosting = (item: unknown, observedAtMs: number): RawPosting | null => mapItem(item, observedAtMs, 'wuzzuf');
export const baytItemToPosting = (item: unknown, observedAtMs: number): RawPosting | null => mapItem(item, observedAtMs, 'bayt');
