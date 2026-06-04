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

function zenModels(): string[] {
  const override = process.env.ZEN_FALLBACK_MODELS;
  if (override) {
    const list = override.split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) return list;
  }
  return DEFAULT_ZEN_MODELS;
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
  const apiKey = process.env.OPENCODE_ZEN_API_KEY;
  if (!apiKey) return null;

  const { system, user, maxTokens = 600, temperature = 0.6, timeoutMs = 15000 } = opts;
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];

  for (const model of zenModels()) {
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
