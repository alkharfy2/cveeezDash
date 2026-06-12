// Shared retry wrapper for Meta Graph API calls (WhatsApp main + sales channels).
// Meta intermittently returns transient errors — most commonly code 2 "API Service:
// An unexpected error has occurred. Please retry your request later." — that its own
// docs instruct clients to retry. Without retries every blip surfaces to moderators
// as a failed send.

const RETRYABLE_META_CODES = new Set([
  1, // API Unknown — usually transient
  2, // API Service — temporary Meta-side outage ("retry your request later")
  4, // API Too Many Calls
  80007, // WABA rate limit
  130429, // Cloud API throughput limit
  131000, // Generic "something went wrong"
  131016, // Service overloaded
]);

const MAX_ATTEMPTS = 3;
// 500ms → 1500ms (+ jitter) keeps worst-case added latency under ~2.5s,
// safely inside Vercel function timeouts even for multi-send webhook flows.
const RETRY_DELAYS_MS = [500, 1500];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface MetaApiResult {
  ok: boolean;
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
  errCode: number;
  errMsg: string;
  fbtrace: string;
}

// makeRequest is a factory (not a Response promise) so each attempt issues a
// fresh fetch — required for FormData bodies which can't be replayed.
export async function fetchMetaWithRetry(
  makeRequest: () => Promise<Response>,
  label: string
): Promise<MetaApiResult> {
  let last: MetaApiResult = {
    ok: false,
    status: 0,
    data: null,
    errCode: 0,
    errMsg: 'الطلب لم يُنفذ',
    fbtrace: '',
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let response: Response;
    try {
      response = await makeRequest();
    } catch (err) {
      // Network-level failure (DNS, connection reset, fetch timeout) — always retryable.
      const msg = err instanceof Error ? err.message : String(err);
      last = { ok: false, status: 0, data: null, errCode: 0, errMsg: `Network error: ${msg}`, fbtrace: '' };
      console.error(`[${label}] network failure (attempt ${attempt}/${MAX_ATTEMPTS}): ${msg}`);
      if (attempt < MAX_ATTEMPTS) {
        await sleep(RETRY_DELAYS_MS[attempt - 1] + Math.floor(Math.random() * 250));
        continue;
      }
      return last;
    }

    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Non-JSON body (e.g. an HTML 502 page from an edge proxy) — fall through
      // to the error path instead of crashing with a JSON parse exception.
    }

    if (response.ok && data) {
      return { ok: true, status: response.status, data, errCode: 0, errMsg: '', fbtrace: '' };
    }

    const apiErr = (data as { error?: { message?: string; code?: number; fbtrace_id?: string } } | null)?.error;
    const errCode = apiErr?.code ?? response.status;
    const errMsg = apiErr?.message || `Invalid response (HTTP ${response.status})`;
    const fbtrace = apiErr?.fbtrace_id || '';
    last = { ok: false, status: response.status, data, errCode, errMsg, fbtrace };

    const retryable =
      (apiErr?.code !== undefined && RETRYABLE_META_CODES.has(apiErr.code)) || response.status >= 500;
    console.error(
      `[${label}] error [${errCode}] (attempt ${attempt}/${MAX_ATTEMPTS}${retryable ? ', retryable' : ''}): ${errMsg}${fbtrace ? ` (fbtrace: ${fbtrace})` : ''}`
    );
    if (!retryable || attempt === MAX_ATTEMPTS) return last;
    await sleep(RETRY_DELAYS_MS[attempt - 1] + Math.floor(Math.random() * 250));
  }

  return last;
}
