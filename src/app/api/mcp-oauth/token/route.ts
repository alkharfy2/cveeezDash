/**
 * OAuth 2.1 token endpoint for both MCP servers.
 *
 * Supports `authorization_code` (with mandatory PKCE S256 verification, done
 * inside `consumeAuthCode`) and `refresh_token`. This is a public client
 * (`token_endpoint_auth_methods_supported: ["none"]`), so there is no client
 * secret; a Basic header is only read as a fallback source of `client_id`.
 *
 * The body MUST be accepted as `application/x-www-form-urlencoded` — a
 * JSON-only parser answers 415 and silently breaks the claude.ai flow. JSON is
 * accepted too, defensively.
 *
 * Nothing here logs (or reflects in an error_description) the code, the
 * verifier, or any issued token.
 */

import { consumeAuthCode, consumeRefreshToken, issueTokens, type McpRole } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  'Access-Control-Max-Age': '86400',
};

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  ...CORS_HEADERS,
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function oauthError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

/**
 * Reads the body once, then decides how to parse it: form-encoded by default
 * (what every MCP client actually sends), JSON when the content type says so or
 * the payload obviously looks like an object.
 */
async function readBody(req: Request): Promise<Record<string, string>> {
  const raw = await req.text();
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();
  const looksJson = contentType.includes('application/json') || raw.trimStart().startsWith('{');

  if (looksJson) {
    try {
      const parsed: unknown = raw.trim().length > 0 ? JSON.parse(raw) : {};
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === 'string') out[key] = value;
          else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
        }
        return out;
      }
    } catch {
      // fall through to form parsing
    }
  }

  const out: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(raw).entries()) out[key] = value;
  return out;
}

/** RFC 6749 §2.3.1 client_id fallback for clients that send HTTP Basic anyway. */
function clientIdFromBasicAuth(req: Request): string {
  const header = req.headers.get('authorization') ?? '';
  if (!/^basic\s+/i.test(header)) return '';
  try {
    const decoded = Buffer.from(header.replace(/^basic\s+/i, '').trim(), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    return decodeURIComponent(idx === -1 ? decoded : decoded.slice(0, idx));
  } catch {
    return '';
  }
}

export async function POST(req: Request): Promise<Response> {
  let body: Record<string, string>;
  try {
    body = await readBody(req);
  } catch {
    return oauthError('invalid_request', 'Request body could not be parsed.');
  }

  const field = (key: string): string => (body[key] ?? '').trim();
  const grantType = field('grant_type');
  const clientId = field('client_id') || clientIdFromBasicAuth(req);

  if (grantType === 'authorization_code') {
    const code = field('code');
    const redirectUri = field('redirect_uri');
    const codeVerifier = field('code_verifier');

    if (!code || !clientId || !redirectUri || !codeVerifier) {
      return oauthError(
        'invalid_request',
        'grant_type=authorization_code requires code, client_id, redirect_uri and code_verifier.',
      );
    }

    let claim: { role: McpRole; scope: string };
    try {
      claim = await consumeAuthCode({ code, clientId, redirectUri, codeVerifier });
    } catch {
      // Deliberately opaque: never restate the code or the verifier.
      return oauthError('invalid_grant', 'Authorization code is invalid, expired, already used, or does not match this client.');
    }

    const tokens = await issueTokens(claim.role, clientId);
    return json(tokens, 200);
  }

  if (grantType === 'refresh_token') {
    const refreshToken = field('refresh_token');
    if (!refreshToken) {
      return oauthError('invalid_request', 'grant_type=refresh_token requires refresh_token.');
    }

    let claim: { role: McpRole; clientId: string };
    try {
      claim = await consumeRefreshToken(refreshToken, clientId);
    } catch {
      return oauthError('invalid_grant', 'Refresh token is invalid, expired, already used, or does not match this client.');
    }

    const tokens = await issueTokens(claim.role, claim.clientId || clientId);
    return json(tokens, 200);
  }

  return oauthError('unsupported_grant_type', 'Supported grant types: authorization_code, refresh_token.');
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
