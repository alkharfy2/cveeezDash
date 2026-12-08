/**
 * Sanad runtime switches — the single place every Sanad route, tick and sender asks
 * "may I run, and may I really send?".
 *
 * Safe by default: with no env set, Sanad is OFF and DRY. Each commit lands on `main`
 * and deploys straight away (owner decision 2026-11-19, docs/sanad/DECISIONS.md #5),
 * so nothing may run until SANAD_ENABLED=true is set on the VPS.
 *
 *   SANAD_ENABLED=true   → the module may run (ticks, webhook processing, screens).
 *   SANAD_KILL=true      → break-glass: everything stops, even if enabled.
 *   SANAD_DRY_RUN=false  → real sends are ALLOWED only if, in addition, NODE_ENV is
 *                          "production" and the runtime doc `sanad_config/runtime`
 *                          says `{ dryRun: false }`. Any other combination stays dry.
 *
 * The runtime doc can also flip `killed: true` without a redeploy.
 */
import { getAdminDb } from '@/lib/firebase-admin';
import type { Firestore } from 'firebase-admin/firestore';
import { sanadLog } from './redact';

export interface SanadRuntime {
  /** Module may run. False whenever `killed` is true. */
  enabled: boolean;
  /** Break-glass from env or the runtime doc. */
  killed: boolean;
  /** True = record outgoing messages/emails instead of sending them. */
  dryRun: boolean;
}

export interface SanadRuntimeDoc {
  killed?: unknown;
  dryRun?: unknown;
}

type Env = Record<string, string | undefined>;

const isTrue = (v: string | undefined) => (v ?? '').trim().toLowerCase() === 'true';
const isFalse = (v: string | undefined) => (v ?? '').trim().toLowerCase() === 'false';

/** Default-OFF opt-in for daily deliveries to active, non-test subscribers. */
export function liveDeliveryEnabled(env: Env = process.env): boolean {
  return isTrue(env.SANAD_LIVE_DELIVERY);
}

/** Pure resolver — all the rules live here so they can be tested without Firestore. */
export function resolveSanadRuntime(env: Env, doc: SanadRuntimeDoc | null): SanadRuntime {
  const killed = isTrue(env.SANAD_KILL) || doc?.killed === true;
  const enabled = isTrue(env.SANAD_ENABLED) && !killed;
  const realSendsAllowed =
    enabled &&
    env.NODE_ENV === 'production' &&
    isFalse(env.SANAD_DRY_RUN) &&
    doc?.dryRun === false;
  return { enabled, killed, dryRun: !realSendsAllowed };
}

export const SANAD_RUNTIME_DOC = 'sanad_config/runtime';
const CACHE_MS = 30_000;
let cache: { at: number; value: SanadRuntime } | null = null;

/**
 * Current runtime switches. Reads the runtime doc only when the env already enables
 * Sanad (zero Firestore reads while the module is off), cached for 30 s per process.
 * If the doc can't be read, Sanad fails closed: killed + dry.
 */
export async function getSanadRuntime(env: Env = process.env): Promise<SanadRuntime> {
  const envOnly = resolveSanadRuntime(env, null);
  if (!envOnly.enabled) return envOnly;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  let value: SanadRuntime;
  try {
    const snap = await getAdminDb().doc(SANAD_RUNTIME_DOC).get();
    value = resolveSanadRuntime(env, snap.exists ? (snap.data() as SanadRuntimeDoc) : null);
  } catch (err) {
    sanadLog.error('runtime', 'runtime doc unreadable — failing closed', err);
    value = { enabled: false, killed: true, dryRun: true };
  }
  cache = { at: Date.now(), value };
  return value;
}

/** Test hook: forget the cached runtime. */
export function resetSanadRuntimeCache(): void {
  cache = null;
}

/** Send-time gate: deliberately independent of the process cache. */
export async function readSanadRuntimeFresh(env: Env = process.env, db?: Firestore): Promise<SanadRuntime> {
  const envOnly = resolveSanadRuntime(env, null);
  if (!envOnly.enabled) return envOnly;
  try {
    const snap = await (db ?? getAdminDb()).doc(SANAD_RUNTIME_DOC).get();
    return resolveSanadRuntime(env, snap.exists ? snap.data() as SanadRuntimeDoc : null);
  } catch (error) {
    sanadLog.error('runtime', 'fresh runtime unreadable — failing closed', error);
    return { enabled: false, killed: true, dryRun: true };
  }
}
