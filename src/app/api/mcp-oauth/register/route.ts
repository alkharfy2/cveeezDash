/**
 * RFC 7591 — Dynamic Client Registration.
 *
 * claude.ai (web/desktop/mobile) registers itself here before starting the
 * authorization-code flow. This is an intentionally open endpoint: registering
 * a client grants nothing on its own — the consent screen at
 * `/api/mcp-oauth/authorize` still requires possession of the server token
 * before any authorization code is minted.
 *
 * Storage/ID generation lives in `@/lib/mcp/oauth` (`registerClient`).
 */

import { registerClient, isAllowedRedirectUri } from '@/lib/mcp/oauth';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';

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
  return new Response(JSON.stringify(body, null, 2), { status, headers: JSON_HEADERS });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export async function POST(req: Request): Promise<Response> {
  // Dynamic client registration is unauthenticated by design, so throttle it hard
  // (per source IP, first x-forwarded-for hop) to blunt storage-flooding abuse.
  const limited = rateLimit(`mcp:register:${getClientIp(req)}`, { maxRequests: 5, windowMs: 3_600_000 });
  if (limited) {
    for (const [k, v] of Object.entries(CORS_HEADERS)) limited.headers.set(k, v);
    limited.headers.set('Cache-Control', 'no-store');
    return limited;
  }

  // Cap the body before parsing: a registration document is tiny, so anything large
  // is abuse. Read as text so the size is checked without materialising huge JSON.
  const raw = await req.text();
  if (raw.length > 4096) {
    return json(
      { error: 'invalid_client_metadata', error_description: 'Registration request is too large.' },
      400,
    );
  }

  let metadata: Record<string, unknown>;
  try {
    const parsed: unknown = raw.trim().length > 0 ? JSON.parse(raw) : {};
    if (!isRecord(parsed)) {
      return json({ error: 'invalid_client_metadata', error_description: 'Body must be a JSON object.' }, 400);
    }
    metadata = parsed;
  } catch {
    return json({ error: 'invalid_client_metadata', error_description: 'Body must be valid JSON.' }, 400);
  }

  // Every redirect_uri must pass the shared allowlist (https on an approved host, or
  // http loopback). A length mismatch means a non-string entry was present.
  const redirectUris = stringArray(metadata.redirect_uris);
  const declaredCount = Array.isArray(metadata.redirect_uris) ? metadata.redirect_uris.length : 0;
  if (
    redirectUris.length === 0 ||
    redirectUris.length !== declaredCount ||
    !redirectUris.every(isAllowedRedirectUri)
  ) {
    return json(
      {
        error: 'invalid_redirect_uri',
        error_description:
          'redirect_uris must be a non-empty array of https URLs on an allowed host, or http loopback URLs, without a fragment. Allowed hosts are configured via the ALLOWED_OAUTH_REDIRECT_HOSTS environment variable.',
      },
      400,
    );
  }

  let created: { client_id: string; client_id_issued_at: number };
  try {
    created = await registerClient(metadata);
  } catch (err) {
    // `@/lib/mcp/oauth` throws Errors carrying the RFC error code on `.code`.
    const message = err instanceof Error ? err.message : 'Registration failed.';
    const code =
      err instanceof Error && typeof (err as Error & { code?: unknown }).code === 'string'
        ? String((err as Error & { code?: unknown }).code)
        : /redirect/i.test(message)
          ? 'invalid_redirect_uri'
          : 'invalid_client_metadata';
    return json({ error: code, error_description: message }, 400);
  }

  const grantTypes = stringArray(metadata.grant_types);
  const responseTypes = stringArray(metadata.response_types);

  return json(
    {
      client_id: created.client_id,
      client_id_issued_at: created.client_id_issued_at,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: grantTypes.length > 0 ? grantTypes : ['authorization_code', 'refresh_token'],
      response_types: responseTypes.length > 0 ? responseTypes : ['code'],
      client_name: typeof metadata.client_name === 'string' ? metadata.client_name : undefined,
      scope: typeof metadata.scope === 'string' ? metadata.scope : 'mcp:read',
    },
    201,
  );
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
