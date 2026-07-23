/**
 * RFC 8414 — OAuth 2.0 Authorization Server Metadata.
 *
 * Served from an optional catch-all so that both
 * `/.well-known/oauth-authorization-server` and the issuer-suffixed form
 * `/.well-known/oauth-authorization-server/api/mcp-admin/mcp` resolve here.
 * The document is identical either way — there is one authorization server for
 * this deployment; the two MCP servers are distinguished by `resource`/`scope`.
 *
 * `/api/mcp-oauth/metadata` returns the exact same body from a non-dotfile path
 * as a fallback (the helper below is deliberately duplicated there instead of
 * living in a shared lib module).
 */

import { originFromRequest } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CACHE_CONTROL = 'public, max-age=300';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  'Access-Control-Max-Age': '86400',
};

/** Duplicated verbatim in `src/app/api/mcp-oauth/metadata/route.ts` — keep both in sync. */
function authorizationServerMetadata(origin: string): Record<string, unknown> {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp-oauth/authorize`,
    token_endpoint: `${origin}/api/mcp-oauth/token`,
    registration_endpoint: `${origin}/api/mcp-oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['mcp:admin', 'mcp:read'],
  };
}

export async function GET(req: Request): Promise<Response> {
  const origin = originFromRequest(req);
  return new Response(JSON.stringify(authorizationServerMetadata(origin), null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': CACHE_CONTROL,
      ...CORS_HEADERS,
    },
  });
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}
