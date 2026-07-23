/**
 * RFC 9728 — OAuth 2.0 Protected Resource Metadata.
 *
 * claude.ai probes `/.well-known/oauth-protected-resource/<mcp-path>` first
 * (e.g. `/.well-known/oauth-protected-resource/api/mcp-admin/mcp`) and only
 * falls back to the bare `/.well-known/oauth-protected-resource`. The optional
 * catch-all segment `[[...path]]` serves both shapes from one file.
 *
 * The `resource` value MUST be byte-identical to the URL the user typed into
 * the connector dialog, otherwise the RFC 8707 audience check on the token
 * endpoint fails, so it is rebuilt from the captured path rather than hardcoded.
 */

import { originFromRequest } from '@/lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Discovery documents are cached globally by URL for ~5 minutes by MCP clients. */
const CACHE_CONTROL = 'public, max-age=300';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  'Access-Control-Max-Age': '86400',
};

/**
 * Least-privilege default when the client probed the bare well-known path (or sent
 * an unparseable one): point at the read-only VIEWER server so an unspecified probe
 * never asks the user for the admin token. Path-specific probes still resolve to
 * whatever they name (e.g. `api/mcp-admin/mcp` → admin).
 */
const DEFAULT_RESOURCE_PATH = 'api/mcp-viewer/mcp';

/** Only plain URL-path characters are echoed back; anything else falls back to the default. */
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;

type RouteContext = { params: Promise<{ path?: string[] }> };

function capturedPath(segments: string[] | undefined): string {
  const parts = (segments ?? []).filter((s) => s.length > 0);
  if (parts.length === 0) return DEFAULT_RESOURCE_PATH;
  if (!parts.every((s) => SAFE_SEGMENT.test(s))) return DEFAULT_RESOURCE_PATH;
  return parts.join('/');
}

export async function GET(req: Request, ctx: RouteContext): Promise<Response> {
  const origin = originFromRequest(req);
  const { path } = await ctx.params;

  const body = {
    resource: `${origin}/${capturedPath(path)}`,
    authorization_servers: [origin],
    scopes_supported: ['mcp:admin', 'mcp:read'],
    bearer_methods_supported: ['header'],
    resource_name: 'CVeeez Dashboard MCP',
  };

  return new Response(JSON.stringify(body, null, 2), {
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
