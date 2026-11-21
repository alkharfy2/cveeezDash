/**
 * L0 test guard (PLAN.md v1.4 §3): a Sanad test may only talk to loopback. Import this FIRST in every
 * Sanad suite that touches the network; any request to a real service throws before it leaves.
 * Not a `.test.ts` file, so the runner never executes it on its own.
 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function isLoopbackUrl(input: string | URL): boolean {
  try {
    const u = new URL(String(input));
    return LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  if (!isLoopbackUrl(url)) {
    return Promise.reject(new Error(`[sanad L0 guard] blocked non-loopback request in a test: ${new URL(url).host}`));
  }
  return realFetch(input, init);
}) as typeof fetch;

// Production credentials never belong in a test process.
for (const k of ['JSEARCH_API_KEY', 'SERPAPI_KEY', 'APIFY_TOKEN', 'ANTHROPIC_API_KEY']) delete process.env[k];

export {};
