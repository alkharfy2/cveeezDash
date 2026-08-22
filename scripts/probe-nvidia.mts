/**
 * What can the NVIDIA-hosted models actually do for THIS pipeline?
 *
 *   npx tsx scripts/probe-nvidia.mts
 *
 * The CV path needs two things from a provider: strict JSON it can validate
 * against a zod schema, and (for harvest) reading a CV file. A model that chats
 * well but cannot do either is not a fallback for this feature, so the probe
 * asks those questions rather than "does it reply".
 *
 * Keys live in .e2e-out/nv-keys.json, which is gitignored — they are not going
 * into the repo.
 */
import fs from 'fs';

const keys = JSON.parse(fs.readFileSync('.e2e-out/nv-keys.json', 'utf8')) as Record<string, string>;
const URL = 'https://integrate.api.nvidia.com/v1/chat/completions';

async function ask(label: string, key: string, body: Record<string, unknown>, ms = 90_000) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const d = await res.json().catch(() => null) as { choices?: { message?: { content?: string; reasoning_content?: string } }[]; error?: unknown; detail?: unknown } | null;
    if (!res.ok || d?.error || d?.detail) {
      console.log(`  ${label.padEnd(22)} ${secs}s  HTTP ${res.status}  ${JSON.stringify(d).slice(0, 160)}`);
      return null;
    }
    const m = d?.choices?.[0]?.message;
    const content = String(m?.content ?? '');
    console.log(`  ${label.padEnd(22)} ${secs}s  ${JSON.stringify(content.slice(0, 120))}${m?.reasoning_content ? '  [+reasoning]' : ''}`);
    return content;
  } catch (e) {
    console.log(`  ${label.padEnd(22)} ${((Date.now() - t0) / 1000).toFixed(1)}s  ${e instanceof Error ? e.message : String(e)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const JSON_TASK = 'Return ONLY this JSON object, no prose, no markdown fence: {"ok": true, "n": 42}';

console.log('\n== 1. PLAIN JSON, no thinking ==');
await ask('deepseek-v4-flash', keys.deepseek, {
  model: 'deepseek-ai/deepseek-v4-flash-0731',
  messages: [{ role: 'user', content: JSON_TASK }],
  max_tokens: 300, temperature: 0.2,
  chat_template_kwargs: { thinking: false },
});
await ask('gemma-4-31b', keys.gemma4, {
  model: 'google/gemma-4-31b-it',
  messages: [{ role: 'user', content: JSON_TASK }],
  max_tokens: 300, temperature: 0.2,
});
await ask('diffusiongemma-26b', keys.diffgemma, {
  model: 'google/diffusiongemma-26b-a4b-it',
  messages: [{ role: 'user', content: JSON_TASK }],
  max_tokens: 300, temperature: 0.2,
});

console.log('\n== 2. ARABIC, which half our CVs are ==');
const AR = 'اكتب جملة واحدة بالعربي الفصيح تصف مهندس مدني خبرة 20 سنة. بدون مقدمات.';
await ask('gemma-4-31b', keys.gemma4, {
  model: 'google/gemma-4-31b-it',
  messages: [{ role: 'user', content: AR }], max_tokens: 300, temperature: 0.3,
});
await ask('deepseek-v4-flash', keys.deepseek, {
  model: 'deepseek-ai/deepseek-v4-flash-0731',
  messages: [{ role: 'user', content: AR }], max_tokens: 300, temperature: 0.3,
  chat_template_kwargs: { thinking: false },
});

process.exit(0);
