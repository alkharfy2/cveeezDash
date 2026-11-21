/**
 * L0 test guard (PLAN.md v1.4 §3): a Sanad test may only talk to loopback. Import this FIRST in every
 * Sanad suite that touches the network; any request to a real service throws before it leaves.
 * Not a `.test.ts` file, so the runner never executes it on its own.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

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

function isLoopbackTarget(args: unknown[]): boolean {
  const first = args[0];
  let url: URL | undefined;
  if (typeof first === 'string' || first instanceof URL) {
    try { url = new URL(String(first)); } catch { return false; }
  }
  const options = (url ? args[1] : first) as { hostname?: unknown; host?: unknown } | undefined;
  const host = options?.hostname ?? options?.host ?? url?.hostname ?? 'localhost';
  if (typeof host !== 'string') return false;
  const hostname = host.replace(/^(\[[^\]]+\]):\d+$/, '$1').replace(/^([^:]+):\d+$/, '$1').toLowerCase();
  return LOOPBACK.has(hostname);
}

// Patch the shared CommonJS objects so SDKs and ESM consumers use the same guard.
const requireBuiltin = createRequire(join(process.cwd(), 'package.json'));
for (const name of ['node:http', 'node:https']) {
  const client = requireBuiltin(name) as typeof import('node:http');
  for (const method of ['request', 'get'] as const) {
    const original = client[method];
    client[method] = function (this: unknown, ...args: unknown[]) {
      if (!isLoopbackTarget(args)) throw new Error('[sanad L0 guard] blocked non-loopback request in a test');
      return Reflect.apply(original, this, args);
    } as typeof original;
  }
}
syncBuiltinESMExports();

// Production credentials never belong in a test process.
for (const name of Object.keys(process.env)) {
  if (/(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY)/i.test(name)
    || /^(SANAD_R2_|SANAD_FILE_LINK_KEY|GEMINI_API_KEY|GOOGLE_GENAI|FIREBASE_SERVICE_ACCOUNT)/i.test(name)
    || name === 'GOOGLE_APPLICATION_CREDENTIALS') delete process.env[name];
}

export {};
