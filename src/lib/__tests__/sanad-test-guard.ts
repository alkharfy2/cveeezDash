/**
 * L0 test guard (PLAN.md v1.4 §3): a Sanad test may only talk to loopback. Import this FIRST in every
 * Sanad suite that touches the network; any request to a real service throws before it leaves.
 * Not a `.test.ts` file, so the runner never executes it on its own.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { installEmulatorTransactionRetry } from './sanad-emulator-transactions';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const guardError = () => new Error('[sanad L0 guard] blocked external operation in a test');
let childProcessAllowed = false;

export function allowGuardedChildProcess(): void {
  childProcessAllowed = true;
}

function guardLookup(args: unknown[]): unknown[] {
  const guarded = args.map((arg) => {
    if (Array.isArray(arg)) return guardLookup(arg);
    if (!arg || typeof arg !== 'object' || !('lookup' in arg) || typeof arg.lookup !== 'function') return arg;
    const lookup = arg.lookup;
    return { ...arg, lookup(this: unknown, ...lookupArgs: unknown[]) {
      const callback = lookupArgs.pop() as (...values: unknown[]) => void;
      return Reflect.apply(lookup, this, [...lookupArgs, (error: unknown, address: unknown, family: unknown) => {
        const addresses = Array.isArray(address) ? address.map((item: { address: string }) => item.address) : [address];
        if (!error && addresses.some((value) => typeof value !== 'string' || !LOOPBACK.has(value.toLowerCase()))) {
          callback(guardError());
        } else callback(error, address, family);
      }]);
    } };
  });
  // Node marks normalized connection arrays with a symbol that must survive wrapping.
  for (const symbol of Object.getOwnPropertySymbols(args)) {
    Object.defineProperty(guarded, symbol, Object.getOwnPropertyDescriptor(args, symbol)!);
  }
  return guarded;
}

export function isLoopbackUrl(input: string | URL): boolean {
  try {
    const u = new URL(String(input));
    return LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

const realFetch = globalThis.fetch;

if (process.env.FIRESTORE_EMULATOR_HOST && !isLoopbackUrl(`http://${process.env.FIRESTORE_EMULATOR_HOST}`)) {
  throw new Error('[sanad L0 guard] FIRESTORE_EMULATOR_HOST must be loopback');
}
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  if (!isLoopbackUrl(url)) {
    let host = 'invalid URL';
    try { host = new URL(url).host; } catch { /* Relative and malformed URLs have no host. */ }
    return Promise.reject(new Error(`[sanad L0 guard] blocked non-loopback request in a test: ${host}`));
  }
  // Reject redirects before fetch can open a connection to a second destination.
  return realFetch(input, { ...init, redirect: 'error' });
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

function isLoopbackSocket(args: unknown[]): boolean {
  // Node passes normalized argument arrays from module helpers to Socket.connect.
  if (Array.isArray(args[0])) return isLoopbackSocket(args[0]);
  const first = args[0];
  // A numeric string is a TCP port (Node treats '443' as a port), so its host must be checked.
  if (typeof first === 'string' && !/^\d+$/.test(first.trim())) return true; // unix socket or named pipe path
  if (typeof first === 'string' || typeof first === 'number') {
    return typeof args[1] !== 'string' || LOOPBACK.has(args[1].toLowerCase());
  }
  const options = (typeof first === 'object' && first !== null ? first : undefined) as
    { path?: unknown; host?: unknown; hostname?: unknown } | undefined;
  if (typeof options?.path === 'string') return true;
  const host = options?.host ?? options?.hostname ?? (typeof args[1] === 'string' ? args[1] : 'localhost');
  return typeof host === 'string' && LOOPBACK.has(host.toLowerCase());
}

// Patch the shared CommonJS objects so SDKs and ESM consumers use the same guard.
const requireBuiltin = createRequire(join(process.cwd(), 'package.json'));
for (const name of ['node:http', 'node:https']) {
  const client = requireBuiltin(name) as typeof import('node:http');
  for (const method of ['request', 'get'] as const) {
    const original = client[method];
    client[method] = function (this: unknown, ...args: unknown[]) {
      if (!isLoopbackTarget(args)) throw new Error('[sanad L0 guard] blocked non-loopback request in a test');
      return Reflect.apply(original, this, guardLookup(args));
    } as typeof original;
  }
}
for (const [name, methods] of [
  ['node:net', ['connect', 'createConnection']], ['node:tls', ['connect']],
] as const) {
  const client = requireBuiltin(name) as Record<string, (...args: unknown[]) => unknown>;
  for (const method of methods) {
    const original = client[method];
    client[method] = function (this: unknown, ...args: unknown[]) {
      if (!isLoopbackSocket(args)) throw new Error('[sanad L0 guard] blocked non-loopback socket in a test');
      return Reflect.apply(original, this, guardLookup(args));
    };
  }
}
const net = requireBuiltin('node:net') as typeof import('node:net');
const originalSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: import('node:net').Socket, ...args: unknown[]) {
  if (!isLoopbackSocket(args)) throw new Error('[sanad L0 guard] blocked non-loopback socket in a test');
  return Reflect.apply(originalSocketConnect, this, guardLookup(args));
} as typeof originalSocketConnect;
const dgram = requireBuiltin('node:dgram') as typeof import('node:dgram');
dgram.createSocket = (() => { throw guardError(); }) as typeof dgram.createSocket;

function guardDns(target: object): void {
  const functions = target as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(target)) {
    const original = functions[name];
    if (!(name === 'lookup' || name.startsWith('resolve')) || typeof original !== 'function') continue;
    functions[name] = function (this: unknown, host: unknown, ...args: unknown[]) {
      if (typeof host !== 'string' || (!LOOPBACK.has(host.toLowerCase()) && !isIP(host))) throw guardError();
      return Reflect.apply(original, this, [host, ...args]);
    };
  }
}
const dns = requireBuiltin('node:dns') as typeof import('node:dns');
guardDns(dns);
guardDns(dns.promises);
guardDns(dns.Resolver.prototype);
guardDns(dns.promises.Resolver.prototype);
const childProcess = requireBuiltin('node:child_process') as Record<string, (...args: unknown[]) => unknown>;
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = childProcess[name];
  childProcess[name] = function (this: unknown, ...args: unknown[]) {
    if (!childProcessAllowed) throw guardError();
    return Reflect.apply(original, this, args);
  };
}
syncBuiltinESMExports();

// Production credentials never belong in a test process.
for (const name of Object.keys(process.env)) {
  if (!/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|HOMEDRIVE|HOMEPATH|OS|PROCESSOR_[A-Z_]+|NUMBER_OF_PROCESSORS|NODE_ENV|TZ|LANG|LC_[A-Z_]+|TERM|CI|FORCE_COLOR|NO_COLOR|FIRESTORE_EMULATOR_HOST|FIREBASE_EMULATOR_HUB|GCLOUD_PROJECT|SANAD_RENDER_TESTS|SANAD_POPPLER_BIN|CHROME_EXECUTABLE_PATH|TSX_[A-Z_]+)$/i.test(name)) delete process.env[name];
}

// Set this AFTER scrubbing inherited env, before any SDK client is created. gax
// probes ADC for its universe-domain check even on an insecure emulator channel.
// Disabling detection avoids external probes; the network guard stays enforced.
process.env.METADATA_SERVER_DETECTION = 'none';

if (process.env.FIRESTORE_EMULATOR_HOST) {
  installEmulatorTransactionRetry((requireBuiltin('@google-cloud/firestore') as typeof import('@google-cloud/firestore')).Firestore);
}

export {};
