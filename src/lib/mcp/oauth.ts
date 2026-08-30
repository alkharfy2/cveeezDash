/**
 * OAuth 2.1 (+ PKCE, + RFC 7591 dynamic client registration) authorization-server core
 * for the two remote MCP servers exposed by this app:
 *
 *   admin  -> /api/mcp-admin/mcp   (read + write + delete)
 *   viewer -> /api/mcp-viewer/mcp  (read only)
 *
 * There are TWO ways a caller can authenticate (see ./auth.ts):
 *   1. a static bearer token from env (`MCP_ADMIN_TOKEN` / `MCP_VIEWER_TOKEN`) — curl,
 *      scripts, `mcp-remote`. Zero Firestore reads.
 *   2. an opaque OAuth access token issued here and stored in Firestore — this is what
 *      claude.ai web/mobile/desktop uses, because the connector UI's static-header
 *      feature is beta/unreliable.
 *
 * SECURITY NOTES
 * - Everything here runs with the Firebase **Admin SDK** (`getAdminDb()`), which bypasses
 *   `firestore.rules` entirely. Nothing in the database enforces authorization for MCP —
 *   it is enforced *only* by this file (who you are) and by `registry.ts` (what you may
 *   touch). Treat every relaxation here as a production data-loss risk.
 * - Tokens are NEVER stored in plaintext: the Firestore doc id is the SHA-256 hex of the
 *   token, so a database leak alone does not yield usable credentials.
 * - Authorization codes are single-use, enforced inside a Firestore transaction.
 * - PKCE is mandatory and S256-only; `plain` is rejected.
 * - This is a PUBLIC client authorization server: no client secrets are ever issued.
 */

import crypto from 'crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';

export type McpRole = 'admin' | 'viewer';

export const OAUTH_CLIENTS = 'mcp_oauth_clients';
export const OAUTH_CODES = 'mcp_oauth_codes';
export const OAUTH_TOKENS = 'mcp_oauth_tokens';

/** Access-token lifetime (seconds). Short: refresh tokens carry the long tail. */
const ACCESS_TTL_SECONDS = 3600; // 1 hour
/** Refresh-token lifetime (seconds). */
const REFRESH_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days
/** Authorization codes are exchanged within seconds; 5 minutes is generous. */
const CODE_TTL_SECONDS = 5 * 60;
/** A static env token shorter than this is treated as unset (fail-closed). */
const MIN_STATIC_TOKEN_LENGTH = 24;

const ADMIN_PATHS = ['/api/mcp-admin/mcp', '/api/mcp-admin'];
const VIEWER_PATHS = ['/api/mcp-viewer/mcp', '/api/mcp-viewer'];

/* -------------------------------------------------------------------------- */
/* internals                                                                   */
/* -------------------------------------------------------------------------- */

/** Cryptographically random, URL-safe token (also safe as a Firestore doc id). */
function randomToken(bytes: number): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** SHA-256 hex — used as the storage key for tokens (never store the token itself). */
function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** SHA-256 raw digest — fixed 32 bytes, so timing-safe compare never leaks length. */
function sha256Buf(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time equality over two arbitrary-length strings (compares digests). */
function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

/** OAuth-shaped error: `message` starts with the RFC error code, and `.code` carries it. */
function oauthError(code: string, description: string): Error {
  const err = new Error(`${code}: ${description}`);
  return Object.assign(err, { code });
}

function nowMs(): number {
  return Date.now();
}

function toMillis(value: unknown): number | null {
  if (value instanceof Timestamp) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function scopeForRole(role: McpRole): string {
  return role === 'admin' ? 'mcp:admin' : 'mcp:read';
}

function isRole(value: unknown): value is McpRole {
  return value === 'admin' || value === 'viewer';
}

/* -------------------------------------------------------------------------- */
/* request helpers                                                             */
/* -------------------------------------------------------------------------- */

/** Canonical, deploy-configured origin (no trailing slash). */
const CANONICAL_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || 'https://cveeez-dashboard.vercel.app').replace(
  /\/+$/,
  '',
);

/**
 * Absolute origin of this deployment, used to build OAuth discovery/metadata URLs.
 *
 * SECURITY: the metadata documents are publicly cacheable, so a spoofed `Host` /
 * `x-forwarded-host` could otherwise poison the advertised issuer + endpoints for the
 * whole cache window. We therefore PIN to the configured canonical origin in
 * production and only derive from the request for local loopback development (where
 * there is no fixed public host and no cache to poison).
 */
export function originFromRequest(req: Request): string {
  const h = req.headers;
  const first = (raw: string | null): string => (raw || '').split(',')[0]!.trim();

  const host = first(h.get('x-forwarded-host')) || first(h.get('host'));
  const isLoopback = !!host && (host.startsWith('localhost') || host.startsWith('127.'));

  if (isLoopback) {
    const forwardedProto = first(h.get('x-forwarded-proto')).toLowerCase();
    const proto = forwardedProto || 'http';
    return `${proto}://${host}`.replace(/\/+$/, '');
  }

  // Any non-loopback (or missing) host resolves to the pinned canonical origin.
  return CANONICAL_ORIGIN;
}

/** Extract the pathname from a full URL or a bare path; null if unparseable. */
function pathnameOf(resource: string): string | null {
  const raw = resource.trim();
  if (!raw) return null;
  try {
    // Relative inputs ('/api/mcp-admin/mcp') need a base; the base is discarded.
    const url = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)
      ? new URL(raw)
      : new URL(raw.startsWith('/') ? raw : `/${raw}`, 'https://mcp.invalid');
    return url.pathname;
  } catch {
    return null;
  }
}

/**
 * Map an RFC 8707 `resource` value (or a bare MCP path) to the server it names.
 *
 * The comparison is on the parsed **pathname** only — a substring match over the whole
 * URL would let `https://evil.test/?x=/api/mcp-admin/mcp` impersonate the admin server.
 */
export function resourceToRole(resource: string): McpRole | null {
  const path = pathnameOf(resource);
  if (!path) return null;
  const normalized = (path.replace(/\/+$/, '') || '/').toLowerCase();
  if (ADMIN_PATHS.includes(normalized)) return 'admin';
  if (VIEWER_PATHS.includes(normalized)) return 'viewer';
  return null;
}

/* -------------------------------------------------------------------------- */
/* static tokens                                                               */
/* -------------------------------------------------------------------------- */

/** The configured static bearer token for a role, or undefined when unset/blank. */
export function staticTokenFor(role: McpRole): string | undefined {
  const raw = (role === 'admin' ? process.env.MCP_ADMIN_TOKEN : process.env.MCP_VIEWER_TOKEN) || '';
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Constant-time check of a presented bearer against the role's static env token.
 *
 * FAIL-CLOSED: an unset, blank, or suspiciously short (< 24 chars) env token means
 * "static auth disabled", never "everything matches". Mirrors the HMAC guard in
 * `src/app/api/waha/webhook/route.ts`.
 */
export function isStaticToken(bearer: string, role: McpRole): boolean {
  const expected = staticTokenFor(role);
  if (!expected || expected.length < MIN_STATIC_TOKEN_LENGTH) return false;
  const presented = (bearer || '').trim();
  if (!presented) return false;
  // Digests are fixed-length, so timingSafeEqual can never throw and no length leaks.
  return safeEqual(presented, expected);
}

/**
 * "Epoch" that ties an issued OAuth token to the static env secret that authorized it:
 * the SHA-256 hex of the role's current static token. Stored on every access/refresh
 * doc; re-derived and compared on verification. Rotating `MCP_ADMIN_TOKEN` /
 * `MCP_VIEWER_TOKEN` changes this value, so every previously issued OAuth token stops
 * verifying at once — an env-only kill switch with no per-token revocation list.
 */
function tokenEpochFor(role: McpRole): string {
  return sha256Hex(staticTokenFor(role) ?? '');
}

/* -------------------------------------------------------------------------- */
/* dynamic client registration (RFC 7591)                                      */
/* -------------------------------------------------------------------------- */

/** Loopback host per RFC 8252, tolerant of WHATWG's bracketed IPv6 form (`[::1]`). */
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * Redirect-URI host allowlist, configurable via the `ALLOWED_OAUTH_REDIRECT_HOSTS`
 * environment variable (comma-separated bare hosts). This is what lets connectors
 * other than Claude — ChatGPT, Gemini, … — register without a code change: add their
 * redirect host to the env var and redeploy. When the env var is unset/empty, the
 * default below is used.
 */
const DEFAULT_ALLOWED_REDIRECT_HOSTS = [
  'claude.ai',
  'claude.com',
  'chatgpt.com',
  'chat.openai.com',
  'openai.com',
  // Google / Gemini custom-connector OAuth redirect host.
  'oauth-redirect.googleusercontent.com',
  // Notion custom-MCP OAuth callback (redirect is https://app.notion.com/workflows/mcp/oauth/callback).
  'notion.com',
];

/** Reduce a configured entry to a bare lowercase host (tolerates a pasted URL or port). */
function normalizeAllowedHost(entry: string): string {
  let h = entry.trim().toLowerCase();
  if (!h) return '';
  if (h.includes('://')) {
    try {
      h = new URL(h).hostname.toLowerCase();
    } catch {
      return '';
    }
  }
  h = h.replace(/\/.*$/, ''); // strip any path
  h = h.replace(/:\d+$/, ''); // strip any port
  return h;
}

/** The current allowed redirect hosts: ALLOWED_OAUTH_REDIRECT_HOSTS, else the default. */
function allowedRedirectHosts(): string[] {
  const raw = (process.env.ALLOWED_OAUTH_REDIRECT_HOSTS || '').trim();
  const list = raw
    ? raw.split(',').map(normalizeAllowedHost).filter((h) => h.length > 0)
    : [];
  return list.length > 0 ? list : DEFAULT_ALLOWED_REDIRECT_HOSTS;
}

/**
 * Host allowlist for redirect URIs. Registration, the consent page and code-mint accept:
 *   (a) an https URL whose host EXACTLY EQUALS, or is a subdomain of, one of the configured
 *       allowed hosts (see `allowedRedirectHosts` / ALLOWED_OAUTH_REDIRECT_HOSTS); or
 *   (b) an http URL on a loopback host — `localhost`, `127.0.0.1`, `[::1]`/`::1` (any port),
 *       for local development.
 * Validation is HOST-ONLY (never the path — connectors like OpenAI change their callback
 * path), and a fragment (#) is always rejected (RFC 6749 §3.1.2). Matching is exact-host or
 * subdomain, never an open wildcard, so `evilchatgpt.com` and `chatgpt.com.evil.com` are
 * both refused. Everything else is denied, so a self-registered client can never turn our
 * consent page into a token-phishing endpoint pointed at an attacker-controlled host.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  if (typeof uri !== 'string' || !uri.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(uri.trim());
  } catch {
    return false;
  }
  if (parsed.hash.length > 0) return false;

  const host = parsed.hostname.toLowerCase();

  if (parsed.protocol === 'https:') {
    return allowedRedirectHosts().some((allowed) => host === allowed || host.endsWith('.' + allowed));
  }

  if (parsed.protocol === 'http:') {
    return isLoopbackHostname(host);
  }

  return false;
}

/**
 * Match a candidate redirect against a client's registered set.
 *   - Non-loopback: EXACT match on the canonical URI (scheme + host + port + path + query
 *     all identical). A connector like ChatGPT registers one fixed callback and re-sends
 *     it verbatim, so nothing looser is needed, and an exact match closes the door on a
 *     registered-but-then-mutated redirect being reused for a different endpoint.
 *   - Loopback (RFC 8252 §7.3): the port is ignored (Claude Code binds an ephemeral
 *     localhost port at runtime), matching scheme + host + path only.
 * A fragment on the candidate is rejected. Registration, the authorize consent page, and
 * code-mint all rely on this one definition so they can never disagree.
 */
export function redirectUriMatchesRegistered(candidate: string, registered: string[]): boolean {
  let want: URL;
  try {
    want = new URL(candidate);
  } catch {
    return false;
  }
  if (want.hash.length > 0) return false;

  const wantIsLoopback = isLoopbackHostname(want.hostname);
  const wantCanonical = want.toString();

  return registered.some((entry) => {
    let have: URL;
    try {
      have = new URL(entry);
    } catch {
      return false;
    }
    if (!wantIsLoopback) {
      // Exact canonical string match for a real (non-loopback) redirect.
      return have.toString() === wantCanonical;
    }
    // Loopback: scheme + host + path, port ignored.
    return (
      have.protocol === want.protocol &&
      have.hostname.toLowerCase() === want.hostname.toLowerCase() &&
      have.pathname === want.pathname
    );
  });
}

/** RFC 8252 + Claude host allowlist (see `isAllowedRedirectUri`). Normalizes for storage. */
function assertValidRedirectUri(uri: unknown): string {
  if (typeof uri !== 'string' || !uri.trim()) {
    throw oauthError('invalid_redirect_uri', 'redirect_uris entries must be non-empty strings');
  }
  const trimmed = uri.trim();
  if (!isAllowedRedirectUri(trimmed)) {
    throw oauthError(
      'invalid_redirect_uri',
      `redirect_uri must be an https URL on an allowed host (configured via ALLOWED_OAUTH_REDIRECT_HOSTS), or http on loopback (localhost/127.0.0.1/[::1]), with no fragment: ${uri}`,
    );
  }
  return new URL(trimmed).toString();
}

/** Trimmed string within a length cap, or undefined when absent/empty. */
function optionalString(value: unknown, maxLen: number): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, maxLen) : undefined;
}

/** Array of strings (bounded), or undefined when absent/empty. */
function optionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const arr = value.filter((v): v is string => typeof v === 'string').slice(0, 20);
  return arr.length > 0 ? arr : undefined;
}

/**
 * Register a public OAuth client. No client secret is ever issued (PKCE replaces it),
 * so possession of a client_id grants nothing on its own.
 *
 * Only a whitelist of RFC 7591 fields is persisted — never the verbatim request body,
 * which is open-DCR attacker-controlled and could carry oversized or credential-shaped
 * keys. `clientName` in particular is stored raw (untrusted) and MUST be escaped by any
 * caller that renders it.
 */
export async function registerClient(
  metadata: Record<string, unknown>,
): Promise<{ client_id: string; client_id_issued_at: number }> {
  const rawUris = metadata['redirect_uris'];
  if (!Array.isArray(rawUris) || rawUris.length === 0) {
    throw oauthError('invalid_client_metadata', 'redirect_uris is required and must be a non-empty array');
  }
  if (rawUris.length > 10) {
    throw oauthError('invalid_client_metadata', 'redirect_uris may contain at most 10 entries');
  }
  const redirectUris = rawUris.map(assertValidRedirectUri);

  const clientName = optionalString(metadata['client_name'], 200) ?? '';

  const clientId = randomToken(24);
  const issuedAtSeconds = Math.floor(nowMs() / 1000);

  // Whitelisted RFC 7591 fields only. Firestore rejects `undefined`, so absent fields
  // are omitted rather than written.
  const doc: Record<string, unknown> = {
    clientId,
    redirectUris,
    clientName,
    createdAt: Timestamp.now(),
    clientIdIssuedAt: issuedAtSeconds,
  };
  const grantTypes = optionalStringArray(metadata['grant_types']);
  if (grantTypes) doc.grantTypes = grantTypes;
  const responseTypes = optionalStringArray(metadata['response_types']);
  if (responseTypes) doc.responseTypes = responseTypes;
  const scope = optionalString(metadata['scope'], 500);
  if (scope) doc.scope = scope;
  const clientUri = optionalString(metadata['client_uri'], 2048);
  if (clientUri) doc.clientUri = clientUri;
  const logoUri = optionalString(metadata['logo_uri'], 2048);
  if (logoUri) doc.logoUri = logoUri;
  const authMethod = optionalString(metadata['token_endpoint_auth_method'], 64);
  if (authMethod) doc.tokenEndpointAuthMethod = authMethod;

  await getAdminDb().collection(OAUTH_CLIENTS).doc(clientId).set(doc);

  return { client_id: clientId, client_id_issued_at: issuedAtSeconds };
}

/**
 * Look up a registered client; null when unknown.
 *
 * CIMD-safe: a URL-shaped `client_id` (contains `/`, or has a `scheme://`) can never be
 * a Firestore doc id, so it is rejected up front rather than allowed to throw. The
 * returned `clientName` is attacker-supplied (open DCR) — callers that render it MUST
 * escape it.
 */
export async function getClient(
  clientId: string,
): Promise<{ clientId: string; redirectUris: string[]; clientName?: string } | null> {
  const id = (clientId || '').trim();
  if (!id) return null;
  if (id.includes('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(id)) return null;
  const snap = await getAdminDb().collection(OAUTH_CLIENTS).doc(id).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  const uris = Array.isArray(data.redirectUris)
    ? data.redirectUris.filter((u): u is string => typeof u === 'string')
    : [];
  const clientName =
    typeof data.clientName === 'string' && data.clientName.length > 0 ? data.clientName : undefined;
  return { clientId: id, redirectUris: uris, clientName };
}

/* -------------------------------------------------------------------------- */
/* authorization codes                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Mint a single-use authorization code (5 min TTL) bound to client + redirect_uri +
 * PKCE challenge + role. The code itself is the Firestore doc id (base64url is doc-id
 * safe) so redemption is a single point read inside a transaction.
 */
export async function createAuthCode(input: {
  role: McpRole;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource?: string;
  scope?: string;
}): Promise<string> {
  const { role, resource } = input;
  const clientId = (input.clientId || '').trim();
  const redirectUri = (input.redirectUri || '').trim();
  const codeChallenge = (input.codeChallenge || '').trim();
  const codeChallengeMethod = (input.codeChallengeMethod || '').trim().toUpperCase();

  if (!isRole(role)) throw oauthError('invalid_request', 'unknown role');
  if (!clientId) throw oauthError('invalid_client', 'client_id is required');
  if (!redirectUri) throw oauthError('invalid_request', 'redirect_uri is required');
  if (!codeChallenge || codeChallenge.length < 43) {
    throw oauthError('invalid_request', 'a PKCE code_challenge (S256) is required');
  }
  // S256 only — `plain` offers no protection against code interception.
  if (codeChallengeMethod !== 'S256') {
    throw oauthError('invalid_request', 'code_challenge_method must be S256');
  }

  // The redirect target must be one the client registered, otherwise a stolen client_id
  // could redirect the code to an attacker-controlled URL. Use the SAME component-wise
  // matcher as the authorize consent page (port-agnostic for loopback per RFC 8252),
  // so a Claude Code ephemeral-port callback that passed consent is not rejected here.
  const client = await getClient(clientId);
  if (!client) throw oauthError('invalid_client', 'unknown client_id — register first (RFC 7591)');
  if (!redirectUriMatchesRegistered(redirectUri, client.redirectUris)) {
    throw oauthError('invalid_request', 'redirect_uri does not match a registered redirect URI');
  }

  const code = randomToken(32);
  await getAdminDb()
    .collection(OAUTH_CODES)
    .doc(code)
    .set({
      role,
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod: 'S256',
      resource: resource || null,
      scope: (input.scope || '').trim() || scopeForRole(role),
      createdAt: Timestamp.now(),
      expiresAt: Timestamp.fromMillis(nowMs() + CODE_TTL_SECONDS * 1000),
    });

  return code;
}

/**
 * Redeem an authorization code. Single-use is enforced *inside* a transaction (a
 * read-then-write would let two concurrent exchanges both succeed).
 */
export async function consumeAuthCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<{ role: McpRole; scope: string }> {
  const code = (input.code || '').trim();
  const clientId = (input.clientId || '').trim();
  const redirectUri = (input.redirectUri || '').trim();
  const codeVerifier = (input.codeVerifier || '').trim();

  if (!code) throw oauthError('invalid_grant', 'code is required');
  if (!clientId) throw oauthError('invalid_client', 'client_id is required');
  if (!codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) {
    throw oauthError('invalid_grant', 'code_verifier must be 43-128 characters (PKCE)');
  }

  const db = getAdminDb();
  const ref = db.collection(OAUTH_CODES).doc(code);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    // Single-use is guaranteed by this existence check on a 256-bit doc id: the code is
    // DELETED on redemption below, so a replay finds nothing here.
    if (!snap.exists) throw oauthError('invalid_grant', 'authorization code is invalid or already used');

    const data = snap.data() || {};

    const expiresAt = toMillis(data.expiresAt);
    if (expiresAt === null || expiresAt <= nowMs()) {
      throw oauthError('invalid_grant', 'authorization code expired');
    }
    if (typeof data.clientId !== 'string' || !safeEqual(data.clientId, clientId)) {
      throw oauthError('invalid_grant', 'authorization code was issued to a different client');
    }
    if (typeof data.redirectUri !== 'string' || data.redirectUri !== redirectUri) {
      throw oauthError('invalid_grant', 'redirect_uri does not match the authorization request');
    }
    if (data.codeChallengeMethod !== 'S256' || typeof data.codeChallenge !== 'string') {
      throw oauthError('invalid_grant', 'authorization code has no usable S256 PKCE challenge');
    }

    // PKCE S256: BASE64URL(SHA256(ASCII(code_verifier))) === code_challenge
    const computed = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
    if (!safeEqual(computed, data.codeChallenge)) {
      throw oauthError('invalid_grant', 'PKCE verification failed');
    }

    const role = isRole(data.role) ? data.role : null;
    if (!role) throw oauthError('invalid_grant', 'authorization code has no valid role');

    // Delete rather than mark used:true — the doc has served its purpose and this keeps
    // the collection from accreting spent codes forever.
    // NOTE (owner action, not settable from code): configure a Firestore TTL policy on
    // the `expiresAt` field for `mcp_oauth_codes` and `mcp_oauth_tokens` so abandoned /
    // expired documents are reaped automatically.
    tx.delete(ref);

    const scope = typeof data.scope === 'string' && data.scope ? data.scope : scopeForRole(role);
    return { role, scope };
  });
}

/* -------------------------------------------------------------------------- */
/* access / refresh tokens                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Issue a fresh access + refresh token pair. Only the SHA-256 hex of each token is
 * persisted (as the doc id) — the plaintext exists solely in the HTTP response.
 */
export async function issueTokens(
  role: McpRole,
  clientId: string,
): Promise<{
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
  scope: string;
}> {
  if (!isRole(role)) throw oauthError('invalid_request', 'unknown role');
  const owner = (clientId || '').trim();
  if (!owner) throw oauthError('invalid_client', 'client_id is required');

  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  const issuedAt = Timestamp.now();
  // Bind both tokens to the current static secret so rotating it revokes them (E3).
  const epoch = tokenEpochFor(role);

  const db = getAdminDb();
  const batch = db.batch();
  batch.set(db.collection(OAUTH_TOKENS).doc(sha256Hex(accessToken)), {
    role,
    clientId: owner,
    kind: 'access',
    epoch,
    createdAt: issuedAt,
    expiresAt: Timestamp.fromMillis(nowMs() + ACCESS_TTL_SECONDS * 1000),
  });
  batch.set(db.collection(OAUTH_TOKENS).doc(sha256Hex(refreshToken)), {
    role,
    clientId: owner,
    kind: 'refresh',
    epoch,
    createdAt: issuedAt,
    expiresAt: Timestamp.fromMillis(nowMs() + REFRESH_TTL_SECONDS * 1000),
  });
  await batch.commit();

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_SECONDS,
    scope: scopeForRole(role),
  };
}

/**
 * Resolve an opaque access token to its role. Exactly ONE Firestore read per call
 * (this runs on every MCP request). Returns null for anything unusable.
 */
export async function verifyAccessToken(token: string): Promise<McpRole | null> {
  const presented = (token || '').trim();
  if (!presented) return null;

  const snap = await getAdminDb().collection(OAUTH_TOKENS).doc(sha256Hex(presented)).get();
  if (!snap.exists) return null;

  const data = snap.data() || {};
  if (data.kind !== 'access') return null; // a refresh token must never authenticate a request
  const expiresAt = toMillis(data.expiresAt);
  if (expiresAt === null || expiresAt <= nowMs()) return null;
  const role = isRole(data.role) ? data.role : null;
  if (!role) return null;
  // Kill switch (E3): reject if the static secret has been rotated since issuance.
  if (typeof data.epoch !== 'string' || !safeEqual(data.epoch, tokenEpochFor(role))) return null;
  return role;
}

/**
 * Redeem a refresh token, rotating it: the presented token is deleted inside the
 * transaction so a replay (or a leaked copy) cannot be used twice. The caller is
 * expected to follow up with `issueTokens`.
 */
export async function consumeRefreshToken(
  refreshToken: string,
  clientId: string,
): Promise<{ role: McpRole; clientId: string }> {
  const presented = (refreshToken || '').trim();
  const owner = (clientId || '').trim();
  if (!presented) throw oauthError('invalid_grant', 'refresh_token is required');
  if (!owner) throw oauthError('invalid_client', 'client_id is required');

  const db = getAdminDb();
  const ref = db.collection(OAUTH_TOKENS).doc(sha256Hex(presented));

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw oauthError('invalid_grant', 'refresh token is invalid or already used');

    const data = snap.data() || {};
    if (data.kind !== 'refresh') throw oauthError('invalid_grant', 'not a refresh token');

    const expiresAt = toMillis(data.expiresAt);
    if (expiresAt === null || expiresAt <= nowMs()) {
      // Expired: clean it up so the collection does not grow forever.
      tx.delete(ref);
      throw oauthError('invalid_grant', 'refresh token expired');
    }
    if (typeof data.clientId !== 'string' || !safeEqual(data.clientId, owner)) {
      throw oauthError('invalid_grant', 'refresh token was issued to a different client');
    }
    const role = isRole(data.role) ? data.role : null;
    if (!role) throw oauthError('invalid_grant', 'refresh token has no valid role');
    // Kill switch (E3): a rotated static secret invalidates all issued OAuth tokens.
    if (typeof data.epoch !== 'string' || !safeEqual(data.epoch, tokenEpochFor(role))) {
      throw oauthError('invalid_grant', 'refresh token has been invalidated (server credential rotated)');
    }

    // Rotation: the old refresh token dies here.
    tx.delete(ref);
    return { role, clientId: owner };
  });
}
