/**
 * Gmail/OAuth configuration for Sanad (Phase C). Every value comes from env; with no client id
 * configured nothing in Phase C works (inert). Google endpoints are fixed constants; only tests
 * substitute loopback fakes through `overrides`.
 */
import { createHash } from 'node:crypto';
import { kekFromEnv, type SanadKek } from './kms';

type Env = Record<string, string | undefined>;
export interface GoogleEndpoints { auth: string; token: string; revoke: string; gmail: string; kms?: string }
export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  gmail: 'https://gmail.googleapis.com',
};
export const SANAD_PUBLIC_ORIGIN = 'https://sanad.cveeez.net';
export const OAUTH_CALLBACK_PATH = '/api/sanad/oauth/callback';

/**
 * The connect form's POST came from our own page (CSRF guard for /api/sanad/oauth/start).
 * A page under a no-referrer policy makes the browser send `Origin: null` on its own form POST,
 * so `null` passes only when the browser-set Sec-Fetch-Site vouches same-origin (a cross-site
 * page cannot forge it). No Origin at all keeps the old-browser path.
 */
export function sameOriginForm(h: { get(name: string): string | null }, home: URL): boolean {
  const site = h.get('sec-fetch-site'), origin = h.get('origin');
  if (h.get('host') !== home.host || (site && site !== 'same-origin')) return false;
  if (origin === null || origin === home.origin) return true;
  return origin === 'null' && site === 'same-origin';
}

export interface GmailConfig {
  clientId: string; clientSecret: string; redirectUri: string; publicOrigin: string;
  appVerified: boolean;
  kek: SanadKek; endpoints: GoogleEndpoints; fetchImpl: typeof fetch;
}
export interface GmailConfigOverrides { kek?: SanadKek; endpoints?: GoogleEndpoints; fetchImpl?: typeof fetch }

const CLIENT_ID = /^[0-9]{6,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/;
/** https anywhere; plain http only for localhost development. No path, query or credentials. */
function origin(raw: string | undefined, fallback: string): string | null {
  try {
    const u = new URL((raw?.trim() || fallback));
    const local = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
    if ((u.protocol !== 'https:' && !local) || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
    return u.origin;
  } catch { return null; }
}

const kekCache = new Map<string, SanadKek>();
function cachedKek(env: Env): SanadKek | null {
  const cacheKey = createHash('sha256').update(`${env.SANAD_KMS_KEY_NAME ?? ''}\0${env.SANAD_KMS_SA_JSON ?? ''}`).digest('hex');
  const hit = kekCache.get(cacheKey);
  if (hit) return hit;
  const kek = kekFromEnv(env);
  if (kek) kekCache.set(cacheKey, kek);
  return kek;
}

/** Null when anything is missing or invalid: callers then refuse (routes 404, sender stays dry). */
export function readGmailConfig(env: Env = process.env, overrides: GmailConfigOverrides = {}): GmailConfig | null {
  const clientId = env.SANAD_GOOGLE_CLIENT_ID?.trim() ?? '', clientSecret = env.SANAD_GOOGLE_CLIENT_SECRET?.trim() ?? '';
  const publicOrigin = origin(env.SANAD_PUBLIC_ORIGIN, SANAD_PUBLIC_ORIGIN);
  if (!CLIENT_ID.test(clientId) || clientSecret.length < 8 || !publicOrigin) return null;
  const kek = overrides.kek ?? cachedKek(env);
  if (!kek) return null;
  return { clientId, clientSecret, publicOrigin, redirectUri: `${publicOrigin}${OAUTH_CALLBACK_PATH}`,
    appVerified: env.SANAD_GMAIL_APP_VERIFIED === 'true',
    kek, endpoints: overrides.endpoints ?? GOOGLE_ENDPOINTS, fetchImpl: overrides.fetchImpl ?? fetch };
}
