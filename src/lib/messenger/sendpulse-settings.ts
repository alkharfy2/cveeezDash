// SendPulse account settings, editable from the dashboard (/dashboard/whatsapp/sendpulse) so
// the owner can switch SendPulse accounts without touching the VPS .env. Stored server-side
// only in `messenger_meta/sendpulse_settings` (no client rule → Admin SDK only, the key never
// reaches a browser). A key saved here wins; otherwise the SENDPULSE_* env vars apply.

import { getDb, Timestamp } from '../whatsapp/db';

export interface SpCleanupSettings {
  /** Delete the stalest SendPulse contacts so the account stays under its subscriber cap. */
  enabled: boolean;
  /** Target contact count — cleanup deletes down to this. */
  keepUnder: number;
  /** Never delete a contact active more recently than this (they may still be mid-chat). */
  minIdleHours: number;
}

export interface SpSettings {
  apiKey: string;
  clientId: string;
  clientSecret: string;
  replyFlowId: string;
  /** Primary-page bot id pinned in env — only honoured while the env account is the live one. */
  envBotId: string;
  source: 'dashboard' | 'env' | 'none';
  cleanup: SpCleanupSettings;
}

export const CLEANUP_DEFAULTS: SpCleanupSettings = { enabled: true, keepUnder: 450, minIdleHours: 24 };
export const CLEANUP_LIMITS = { keepUnderMin: 50, keepUnderMax: 100000, minIdleMin: 6, minIdleMax: 24 * 30 };

const env = (k: string) => (process.env[k] || '').trim();
export const settingsRef = () => getDb().collection('messenger_meta').doc('sendpulse_settings');

const TTL_MS = 60 * 1000;
let cache: { at: number; s: SpSettings } | null = null;

export function invalidateSpSettings(): void {
  cache = null;
}

export function normalizeCleanup(raw: unknown): SpCleanupSettings {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<SpCleanupSettings>;
  const num = (v: unknown, def: number, min: number, max: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : CLEANUP_DEFAULTS.enabled,
    keepUnder: num(c.keepUnder, CLEANUP_DEFAULTS.keepUnder, CLEANUP_LIMITS.keepUnderMin, CLEANUP_LIMITS.keepUnderMax),
    minIdleHours: num(c.minIdleHours, CLEANUP_DEFAULTS.minIdleHours, CLEANUP_LIMITS.minIdleMin, CLEANUP_LIMITS.minIdleMax),
  };
}

export async function getSpSettings(): Promise<SpSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.s;
  let d: Record<string, unknown> = {};
  try {
    d = (await settingsRef().get()).data() || {};
  } catch (e) {
    // A Firestore hiccup must not take sending down — fall back to env (or the last good copy).
    console.warn('[sendpulse] settings read failed, using env:', e);
    if (cache) return cache.s;
  }
  const dashKey = String(d.apiKey || '').trim();
  const s: SpSettings = dashKey
    ? { apiKey: dashKey, clientId: '', clientSecret: '', replyFlowId: String(d.replyFlowId || '').trim(), envBotId: '', source: 'dashboard', cleanup: normalizeCleanup(d.cleanup) }
    : {
        apiKey: env('SENDPULSE_API_KEY'),
        clientId: env('SENDPULSE_CLIENT_ID'),
        clientSecret: env('SENDPULSE_CLIENT_SECRET'),
        replyFlowId: String(d.replyFlowId || '').trim() || env('SENDPULSE_REPLY_FLOW_ID'),
        envBotId: env('SENDPULSE_FB_BOT_ID'),
        source: env('SENDPULSE_API_KEY') || (env('SENDPULSE_CLIENT_ID') && env('SENDPULSE_CLIENT_SECRET')) ? 'env' : 'none',
        cleanup: normalizeCleanup(d.cleanup),
      };
  cache = { at: Date.now(), s };
  return s;
}

export async function saveSpSettings(patch: Record<string, unknown>, uid: string): Promise<void> {
  await settingsRef().set({ ...patch, updatedAt: Timestamp.now(), updatedBy: uid }, { merge: true });
  invalidateSpSettings();
}
