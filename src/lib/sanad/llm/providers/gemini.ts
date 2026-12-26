import { createHash } from 'node:crypto';
import { GEMINI_THINKING_BUDGET, type SanadLlmProvider, type SanadUsage } from '../types';
import { structuredJsonSchema } from '../schema';
import { safeErrorDetail, sanadLog } from '../../redact';
import { isTestEndpoint, patchJson, postJson, requiredMaxTokens, SanadProviderHttpError, SanadProviderParseError, type ProviderOptions } from './http';

export { GEMINI_THINKING_BUDGET };

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  usageMetadata?: { promptTokenCount: number; cachedContentTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

const CACHE_TTL_MS = 3_600_000;
const CACHE_TTL = `${CACHE_TTL_MS / 1000}s`;
/** Not used this close to its end; also the most an extension can take to arrive. */
const CACHE_MARGIN_MS = 60_000;
const CACHE_PAUSE_MS = 10 * 60_000;
const MAX_CACHES = 20;
/** Caps the warm-up answer; its one-word question is shorter still. */
const WARM_UP_TOKENS = 16;

/** A system text kept at Google (explicit caching). It lives in memory only: after a restart or a new day's prompt the old one just expires. */
interface PromptCache {
  /** Set once the cache exists AND answered a first call. */
  name?: string;
  expiresMs: number;
  extendAtMs: number;
  /** Never less than the cached text: its bytes, then the smallest prompt seen, then Google's own count. */
  tokens: number;
  seenMs: number;
  /** After a failure nobody uses or creates it before this time; repeated failures double the wait. */
  pausedUntilMs: number;
  failures: number;
  /** The one creation or extension in flight. It never rejects. */
  job?: Promise<void>;
}
const caches = new Map<string, PromptCache>();

/** For tests: resolves when no cache is being created or extended. */
export async function geminiCachesIdle(): Promise<void> {
  await Promise.all([...caches.values()].map((cache) => cache.job));
}

/** `busy`: the same text was also asked for less than one TTL ago, so a cache would have paid off. */
function promptCache(identity: readonly string[], systemText: string, nowMs: number): { cache: PromptCache; busy: boolean } {
  const key = createHash('sha256').update(JSON.stringify([...identity, systemText])).digest('hex');
  const cache = caches.get(key) ?? { expiresMs: 0, extendAtMs: 0, tokens: Buffer.byteLength(systemText, 'utf8'), seenMs: -Infinity, pausedUntilMs: 0, failures: 0 };
  const busy = nowMs - cache.seenMs < CACHE_TTL_MS;
  cache.seenMs = nowMs;
  caches.delete(key);
  caches.set(key, cache); // the least recently used comes first
  if (caches.size > MAX_CACHES) caches.delete(caches.keys().next().value!);
  return { cache, busy };
}

const isLive = (cache: PromptCache, nowMs: number) => cache.name !== undefined && nowMs < cache.expiresMs - CACHE_MARGIN_MS;

/** Many requests can meet the same outage; it counts once. */
function pauseCache(cache: PromptCache): void {
  const nowMs = Date.now();
  if (nowMs < cache.pausedUntilMs) return;
  cache.pausedUntilMs = nowMs + CACHE_PAUSE_MS * 2 ** Math.min(cache.failures++, 6);
}

export function geminiPaidProvider({ apiKey, model, baseUrl = 'https://generativelanguage.googleapis.com', paidConfirmed, timeoutMs }: ProviderOptions & { model: string; paidConfirmed: boolean }): SanadLlmProvider {
  const testOnly = isTestEndpoint(baseUrl, 'https://generativelanguage.googleapis.com');
  const api = `${baseUrl.replace(/\/$/, '')}/v1beta`;
  const init = (body: unknown): RequestInit => ({ headers: { 'x-goog-api-key': apiKey, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const generate = (body: unknown) => postJson<GeminiResponse>(`${api}/models/${encodeURIComponent(model)}:generateContent`, init(body), timeoutMs);

  async function createCache(cache: PromptCache, systemInstruction: unknown): Promise<void> {
    const startedMs = Date.now();
    const made = await postJson<{ name?: unknown; usageMetadata?: { totalTokenCount?: unknown } }>(`${api}/cachedContents`,
      init({ model: `models/${model}`, systemInstruction, ttl: CACHE_TTL }), timeoutMs);
    if (typeof made?.name !== 'string' || !/^cachedContents\/[\w-]+$/.test(made.name)) throw new SanadProviderParseError();
    // The first answer from a new cache took 9–23 s (2026-12-23), later ones 2–3 s: a ping waits for it, not a customer.
    await generate({ cachedContent: made.name, contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      generationConfig: { maxOutputTokens: WARM_UP_TOKENS, thinkingConfig: { thinkingBudget: 0 } } });
    const counted = made.usageMetadata?.totalTokenCount;
    if (Number.isSafeInteger(counted) && Number(counted) > 0) cache.tokens = Number(counted);
    cache.name = made.name;
    cache.expiresMs = startedMs + CACHE_TTL_MS;
    cache.extendAtMs = startedMs + CACHE_TTL_MS / 2;
    sanadLog.info('llm', 'gemini prompt cache ready', { model });
  }

  async function extendCache(cache: PromptCache, name: string): Promise<void> {
    const startedMs = Date.now();
    cache.extendAtMs = Infinity; // one try: after a failure the cache simply expires
    await patchJson<unknown>(`${api}/${name}?updateMask=ttl`, init({ ttl: CACHE_TTL }), timeoutMs);
    cache.expiresMs = startedMs + CACHE_TTL_MS;
    cache.extendAtMs = startedMs + CACHE_TTL_MS / 2;
  }

  function inBackground(cache: PromptCache, step: 'create' | 'extend', work: Promise<void>): void {
    cache.job = work.catch((err: unknown) => {
      if (step === 'create') pauseCache(cache);
      sanadLog.warn('llm', 'gemini prompt cache failed', { model, step, ...safeErrorDetail(err) });
    }).finally(() => { cache.job = undefined; });
  }

  /**
   * After a billed answer: extend a cache in use, or start one, without holding the customer. This request reports the whole
   * cost at its upper bound, so the ledger has it even when the background work fails or the process stops.
   */
  function keepCache(cache: PromptCache, busy: boolean, cachedName: string | undefined, systemInstruction: unknown, usage: SanadUsage): void {
    if (!Number.isSafeInteger(usage.inputTokens) || usage.inputTokens <= 0) return;
    const nowMs = Date.now();
    cache.tokens = Math.min(cache.tokens, usage.inputTokens);
    if (cache.job) return;
    if (cachedName !== undefined) {
      if (cache.name !== cachedName || nowMs < cache.extendAtMs) return;
      usage.cacheTokenHours = Math.ceil(cache.tokens * (nowMs + CACHE_TTL_MS + CACHE_MARGIN_MS - cache.expiresMs) / 3_600_000);
      inBackground(cache, 'extend', extendCache(cache, cachedName));
    } else if (busy && !isLive(cache, nowMs) && nowMs >= cache.pausedUntilMs) {
      usage.cacheWriteTokens = cache.tokens;
      usage.cacheTokenHours = Math.ceil(cache.tokens * CACHE_TTL_MS / 3_600_000);
      // The warm-up call: one reading of the new cache, a word, and its answer.
      usage.inputTokens += cache.tokens + WARM_UP_TOKENS;
      usage.cachedInputTokens = cache.tokens;
      usage.outputTokens += WARM_UP_TOKENS;
      inBackground(cache, 'create', createCache(cache, systemInstruction));
    }
  }

  return {
    id: 'gemini-paid', model, trainsOnInputs: !paidConfirmed, testOnly,
    async structured(req) {
      // Pretty-printed answers and \u escapes cost twice the output tokens (2026-12-23).
      const systemText = req.system + '\n\nAnswer with JSON only, compact on one line, Arabic letters written as they are and never as \\u escapes, matching this JSON Schema:\n'
        + JSON.stringify(structuredJsonSchema(req));
      const systemInstruction = { parts: [{ text: systemText }] };
      const body = {
        contents: [{ role: 'user', parts: [
          ...(req.documents ?? []).map((doc) => ({ inlineData: { mimeType: doc.mimeType, data: doc.base64 } })),
          ...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })),
          { text: req.user },
        ] }],
        generationConfig: {
          responseMimeType: 'application/json',
          maxOutputTokens: requiredMaxTokens(req.maxTokens) + GEMINI_THINKING_BUDGET, // headroom stays whatever the request asks for
          thinkingConfig: { thinkingBudget: req.thinkingBudget ?? GEMINI_THINKING_BUDGET },
        },
      };
      const nowMs = Date.now();
      const shared = req.cacheSystem === true ? promptCache([apiKey, api, model], systemText, nowMs) : undefined;
      let cachedName = shared && isLive(shared.cache, nowMs) && nowMs >= shared.cache.pausedUntilMs ? shared.cache.name : undefined;
      let answer: GeminiResponse;
      if (shared && cachedName !== undefined) {
        try {
          answer = await generate({ cachedContent: cachedName, ...body });
          shared.cache.failures = 0;
        } catch (err) {
          const status = err instanceof SanadProviderHttpError ? err.status : undefined;
          // A timeout or server error may be billed, so it is not repeated; the next customers go without the cache for a while.
          if (status === undefined || status >= 500) pauseCache(shared.cache);
          if (status !== 400 && status !== 403 && status !== 404) throw err;
          answer = await generate({ systemInstruction, ...body });
          // It works without the cache, so the cache was the problem (a bad file is refused both ways and costs no cache).
          if (shared.cache.name === cachedName) shared.cache.name = undefined;
          pauseCache(shared.cache);
          cachedName = undefined;
        }
      } else answer = await generate({ systemInstruction, ...body });
      const meta = answer.usageMetadata;
      const usage: SanadUsage | undefined = meta ? { provider: 'gemini-paid', model, inputTokens: meta.promptTokenCount, outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
        ...(cachedName !== undefined ? { cachedInputTokens: meta.cachedContentTokenCount ?? 0 } : {}) } : undefined;
      if (shared && usage) keepCache(shared.cache, shared.busy, cachedName, systemInstruction, usage);
      const candidate = answer.candidates?.[0];
      if (candidate?.finishReason === 'MAX_TOKENS') {
        return { json: undefined, usage, noAnswer: true, reason: 'max_tokens' };
      }
      const text = candidate?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
      try {
        return { json: JSON.parse(text) as unknown, usage };
      } catch {
        return { json: undefined, usage, noAnswer: true, reason: 'unparseable' };
      }
    },
  };
}
