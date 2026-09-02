// OpenCode Zen "waterfall" text fallback.
//
// When the primary engine (Gemini, via Genkit) is out of quota or down,
// `generateAutoReply` falls through to this chain. It tries OpenCode Zen models
// in capability order through the OpenAI-compatible /chat/completions endpoint
// and returns the first clean reply.
//
// Ordering trick: paid models are listed FIRST. While the Zen workspace balance
// is $0 they return 401 "Insufficient balance" and are skipped automatically;
// the moment the workspace is funded (credits / Go plan) they start being used
// with no code change. The free models sit at the bottom as the always-on tier.
//
// Config (env):
//   OPENCODE_ZEN_API_KEY  — Zen API key (sk-...). Required; without it this no-ops.
//   ZEN_FALLBACK_MODELS   — optional comma-separated override of the model order.

const ZEN_BASE = 'https://opencode.ai/zen/v1';

const DEFAULT_ZEN_MODELS = [
  // paid — activate automatically once the Zen workspace has balance / a Go plan
  'glm-5.1',
  'kimi-k2.6',
  'minimax-m2.7',
  // free — work today without any balance
  'deepseek-v4-flash-free',
  'minimax-m3-free',
  'mimo-v2.5-free',
];

// Discover the models THIS Zen account can actually use, from the OpenAI-compatible
// /models endpoint. Hardcoded model ids go stale on renames (the old list silently
// failed every call); discovery self-heals. Cached for 10 min.
let zenModelCache: { ids: string[]; at: number } | null = null;
const ZEN_MODELS_TTL_MS = 10 * 60_000;

async function discoverZenModels(apiKey: string): Promise<string[]> {
  if (zenModelCache && Date.now() - zenModelCache.at < ZEN_MODELS_TTL_MS) return zenModelCache.ids;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${ZEN_BASE}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const ids: string[] = Array.isArray(data?.data)
      ? data.data
          .map((m: { id?: unknown }) => m?.id)
          .filter((x: unknown): x is string => typeof x === 'string')
      : [];
    // Prefer free / no-balance models first so we still get a reply at $0 balance.
    ids.sort((a, b) => Number(b.includes('free')) - Number(a.includes('free')));
    if (ids.length) zenModelCache = { ids, at: Date.now() };
    return ids;
  } catch {
    return [];
  }
}

// Model list to try, in priority: explicit env override → live-discovered → hardcoded.
async function resolveZenModels(apiKey: string): Promise<string[]> {
  const override = process.env.ZEN_FALLBACK_MODELS;
  if (override) {
    const list = override.split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) return list;
  }
  const discovered = await discoverZenModels(apiKey);
  return discovered.length ? discovered : DEFAULT_ZEN_MODELS;
}

// Exported so the AI-health probe can show which models the account actually exposes.
export async function listZenModels(): Promise<string[]> {
  const apiKey = process.env.OPENCODE_ZEN_API_KEY?.trim();
  if (!apiKey) return [];
  return discoverZenModels(apiKey);
}

// Some Zen models (MiniMax, other reasoning models) wrap their chain-of-thought
// in <think>...</think> inside `content`. Strip it so only the user-facing reply
// is returned.
function stripThinking(s: string): string {
  return s
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();
}

export interface ZenReply {
  text: string;
  model: string;
}

/**
 * Try the Zen model chain and return the first clean reply, or null if the key
 * is missing or every model fails. Never throws — callers use it as a soft
 * fallback before dropping to the next engine.
 */
export async function generateZenReply(opts: {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<ZenReply | null> {
  // .trim() for the same reason every other key read in this file has it: a key
  // added over stdin (`vercel env add`) carries a trailing newline, and the
  // provider then answers 401 for a key that is otherwise correct. This one read
  // was the only one still missing it — and it is the only fallback provider
  // currently answering, so it is the one that matters most.
  const apiKey = process.env.OPENCODE_ZEN_API_KEY?.trim();
  if (!apiKey) return null;

  const { system, user, maxTokens = 600, temperature = 0.6, timeoutMs = 15000 } = opts;
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];

  const models = await resolveZenModels(apiKey);
  // Cap attempts so a long catalog can't blow the latency budget; failures skip fast.
  for (const model of models.slice(0, 8)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${ZEN_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature }),
        signal: controller.signal,
      });
      // 401 "Insufficient balance" (locked paid model), 429 (rate limit), etc.
      // → just move on to the next model in the chain.
      if (!res.ok) continue;

      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (typeof raw !== 'string') continue;

      const text = stripThinking(raw);
      if (text) return { text, model };
    } catch {
      // network error / timeout / abort → try the next model
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

// ── Groq fallback (OpenAI-compatible) ───────────────────────────────────────
// Fast, generous free limits — the most reliable fallback when Gemini is rate
// limited and the Zen chain is exhausted. Uses GROQ_API_KEY (no-ops without it).
const GROQ_BASE = 'https://api.groq.com/openai/v1';
const GROQ_MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];

export interface GroqReply {
  text: string;
  model: string;
}

/**
 * Try the Groq model chain and return the first clean reply, or null if the key
 * is missing or every model fails. Never throws. Pass `json: true` to force a
 * valid JSON object (for structured extraction — the prompt must mention JSON).
 */
export async function generateGroqReply(opts: {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean;
  timeoutMs?: number;
}): Promise<GroqReply | null> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) return null;

  const { system, user, maxTokens = 800, temperature = 0.4, json = false, timeoutMs = 20000 } = opts;
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];

  for (const model of GROQ_MODELS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${GROQ_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: maxTokens,
          temperature,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) continue; // 429 rate limit / 5xx → next model

      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (typeof raw !== 'string') continue;

      const text = stripThinking(raw);
      if (text) return { text, model };
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

// ── NVIDIA NIM fallback (OpenAI-compatible) ──────────────────────────────────
// Another independent recovery provider (integrate.api.nvidia.com). Uses
// NVIDIA_API_KEY (no-ops without it). Override model(s) via NVIDIA_MODEL (CSV).
const NVIDIA_BASE = 'https://integrate.api.nvidia.com/v1';
// gemma-4-31b-it leads (2026-08-05): 4-case Arabic sales head-to-head — followed the stated-budget
// rule verbatim («هنعملهولك بـ150ج»), honest identity, clean Egyptian Arabic. ~13s warm; cold
// starts (2min+) simply hit the timeout and fall through, which is acceptable for a fallback.
/**
 * Ordered by MEASURED availability, not by parameter count.
 *
 * Probed against this project's own NVIDIA keys (scripts/probe-nvidia.mts):
 *
 *   diffusiongemma-26b   2.8 s text JSON, 2.5 s reading a real CV image
 *   gemma-4-31b          no response at all — 150 s of streaming, zero tokens
 *   deepseek-v4-flash    same, with and without its thinking flag
 *
 * gemma-4 used to head this list, which meant every call spent its whole
 * timeout on a model the free tier does not currently serve before reaching one
 * that does. All three are LISTED by /v1/models on all three keys — the
 * catalogue is not availability, exactly as with Gemini's retired 2.5 line.
 *
 * The dead entries stay, last: they cost one timeout each if the fast one is
 * ever down, and they come back without a deploy if NVIDIA starts serving them.
 */
const NVIDIA_DEFAULT_MODELS = [
  'google/diffusiongemma-26b-a4b-it',
  'google/gemma-4-31b-it',
  'qwen/qwen3.5-122b-a10b',
];

function nvidiaModels(): string[] {
  const override = process.env.NVIDIA_MODEL;
  if (override) {
    const list = override.split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) return list;
  }
  return NVIDIA_DEFAULT_MODELS;
}

export interface NvidiaReply {
  text: string;
  model: string;
}

export async function generateNvidiaReply(opts: {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<NvidiaReply | null> {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) return null;

  const { system, user, maxTokens = 600, temperature = 0.6, timeoutMs = 20000 } = opts;
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];

  for (const model of nvidiaModels()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model, messages, max_tokens: maxTokens, temperature, top_p: 0.95,
          // Gemma-4 NIM defaults to thinking mode — pure latency for 1-2 sentence sales replies.
          // Scoped to gemma-4 so other NIM models don't reject an unknown kwarg.
          ...(model.includes('gemma-4') ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) continue;

      const data = await res.json();
      const raw = data?.choices?.[0]?.message?.content;
      if (typeof raw !== 'string') continue;

      const text = stripThinking(raw);
      if (text) return { text, model };
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

// ── MiniMax-M3 fallback (via NVIDIA NIM, OpenAI-compatible) ───────────────────
// MiniMax-M3 produces noticeably BETTER Egyptian Arabic than the other fallbacks
// (polite, correct prices, no insults / scaffold leaks / hallucinations) — so it's
// tried FIRST in the fallback chain. Same integrate.api.nvidia.com endpoint as NVIDIA
// NIM. Uses MINIMAX_API_KEY (falls back to NVIDIA_API_KEY); model override via
// MINIMAX_MODEL. Latency is erratic (cold starts can be 40s+) so the timeout is
// bounded short — on timeout the caller just falls through to the other providers.
const MINIMAX_DEFAULT_MODEL = 'minimaxai/minimax-m3';

export interface MiniMaxReply { text: string; model: string; }

export async function generateMiniMaxReply(opts: {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<MiniMaxReply | null> {
  const apiKey = (process.env.MINIMAX_API_KEY || process.env.NVIDIA_API_KEY)?.trim();
  if (!apiKey) return null;

  const model = process.env.MINIMAX_MODEL?.trim() || MINIMAX_DEFAULT_MODEL;
  // 8s: measured M3 latency is bimodal (~1–4s when warm, else 30s+). 8s captures the warm path and
  // cuts the wasted wait on a cold start — DiffusionGemma (step 0) is the reliable fast fallback.
  const { system, user, maxTokens = 1024, temperature = 0.7, timeoutMs = 8000 } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: maxTokens,
        temperature,
        top_p: 0.95,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content;
    if (typeof raw !== 'string') return null;

    const text = stripThinking(raw);
    return text ? { text, model } : null;
  } catch {
    return null; // network / timeout / abort → caller falls through
  } finally {
    clearTimeout(timer);
  }
}

// ── DiffusionGemma fallback (via NVIDIA NIM, OpenAI-compatible) ───────────────
// google/diffusiongemma-26b-a4b-it — a DIFFUSION LLM (parallel token generation).
// Measured: clean Egyptian Arabic on par with MiniMax-M3 but CONSISTENTLY FAST
// (~600–1100ms vs M3's erratic 1–56s with frequent 30s timeouts), so it's the PRIMARY
// fallback (step 0 of the chain). Same integrate.api.nvidia.com endpoint. Uses
// NVIDIA_API_KEY (or MINIMAX_API_KEY); model override via DIFFUSIONGEMMA_MODEL.
// `enable_thinking` is left OFF — it ~doubles tokens/latency for no benefit on short replies.
const DIFFUSIONGEMMA_DEFAULT_MODEL = 'google/diffusiongemma-26b-a4b-it';

export interface DiffusionReply { text: string; model: string; }

export async function generateDiffusionGemmaReply(opts: {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<DiffusionReply | null> {
  const apiKey = (process.env.NVIDIA_API_KEY || process.env.MINIMAX_API_KEY)?.trim();
  if (!apiKey) return null;

  const model = process.env.DIFFUSIONGEMMA_MODEL?.trim() || DIFFUSIONGEMMA_DEFAULT_MODEL;
  const { system, user, maxTokens = 1024, temperature = 0.7, timeoutMs = 10000 } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        max_tokens: maxTokens,
        temperature,
        top_p: 0.95,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content;
    if (typeof raw !== 'string') return null;

    const text = stripThinking(raw);
    return text ? { text, model } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
