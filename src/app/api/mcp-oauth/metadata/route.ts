/**
 * Mirror of `/.well-known/oauth-authorization-server` on a stable, non-dotfile
 * path.
 *
 * Some build/CDN pipelines mishandle directories whose name starts with a dot,
 * so this endpoint exists as an always-reachable copy of the RFC 8414 document.
 * The body helper is intentionally duplicated (not imported) so neither file can
 * break the other.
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

/** Duplicated verbatim from `src/app/.well-known/oauth-authorization-server/[[...path]]/route.ts`. */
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
