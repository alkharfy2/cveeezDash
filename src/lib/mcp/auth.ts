/**
 * Bearer-token guard for the two remote MCP servers.
 *
 * TWO authentication paths land on the same `McpRole`:
 *   1. STATIC token — `Authorization: Bearer <MCP_ADMIN_TOKEN|MCP_VIEWER_TOKEN>`.
 *      Constant-time compare against env, zero Firestore reads. Used by curl, scripts
 *      and `mcp-remote`.
 *   2. OAUTH access token — an opaque token minted by this app's authorization server
 *      (see ./oauth.ts) and looked up by SHA-256 hash in Firestore (one read). Used by
 *      claude.ai web/mobile/desktop.
 *
 * WHY THIS FILE IS THE PERIMETER: every MCP tool reaches Firestore through
 * `getAdminDb()` (Firebase Admin SDK), which **bypasses `firestore.rules` completely**.
 * No database rule will stop an unauthenticated caller. Authorization is code-enforced
 * in exactly two places — here (WHO you are) and `registry.ts` (WHAT you may read or
 * write). Never weaken either without treating it as a production security change.
 *
 * Tokens (or any prefix of them) are never logged.
 */

import { originFromRequest, isStaticToken, verifyAccessToken, type McpRole } from './oauth';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

/** Pull the bearer credential out of the Authorization header ('' when absent). */
function bearerFromRequest(req: Request): string {
  // Headers.get() is already case-insensitive on the header name.
  const raw = req.headers.get('authorization') || '';
  const match = /^\s*Bearer\s+(.+)\s*$/i.exec(raw);
  return match ? match[1]!.trim() : '';
}

/**
 * Resolve the caller of an MCP request to a role, or null when unauthenticated.
 *
 * The returned role must EQUAL the role of the server being called: an admin token is
 * not silently downgraded to run on the viewer server, and a viewer token can never
 * satisfy the admin server.
 */
export async function resolveMcpAuth(req: Request, role: McpRole): Promise<McpRole | null> {
  const bearer = bearerFromRequest(req);
  if (!bearer) return null;

  // Path 1: static env token — no Firestore read at all.
  if (isStaticToken(bearer, role)) return role;

  // Path 2: stored OAuth access token — exactly one Firestore read.
  let tokenRole: McpRole | null = null;
  try {
    tokenRole = await verifyAccessToken(bearer);
  } catch (err) {
    // Firestore hiccup -> fail closed. Log the error only, never the credential.
    console.error('[mcp-auth] access-token lookup failed', err);
    return null;
  }

  return tokenRole === role ? role : null;
}

/** 401 that tells an MCP client where to discover this server's OAuth metadata. */
function unauthorized(req: Request, role: McpRole): Response {
  const origin = originFromRequest(req);
  const resourceMetadata = `${origin}/.well-known/oauth-protected-resource/api/mcp-${role}/mcp`;
  return new Response(JSON.stringify({ error: 'invalid_token' }), {
    status: 401,
    headers: {
      // RFC 9728: this header is what makes claude.ai kick off OAuth discovery instead
      // of just giving up — it is REQUIRED, not decorative.
      'WWW-Authenticate': `Bearer error="invalid_token", error_description="Authentication required", resource_metadata="${resourceMetadata}"`,
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * Wrap an mcp-handler request handler with the bearer guard (and CORS preflight).
 *
 * No route in this repo exports OPTIONS and no CORS headers are applied globally, so
 * without the preflight branch any browser-side MCP client would fail before it ever
 * sent the Authorization header.
 */
export function withMcpBearer(
  role: McpRole,
  handler: (req: Request) => Promise<Response>,
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const resolved = await resolveMcpAuth(req, role);
    if (resolved !== role) return unauthorized(req, role);

    // OPTIONS and 401 carry CORS, but the success response from the wrapped handler
    // does not — so browser-based MCP clients could authenticate yet not read the body.
    // Re-wrap it: same status + body stream (streaming-safe, never buffered) + all of
    // the handler's own headers, plus the CORS grants a browser needs.
    const res = await handler(req);
    const headers = new Headers(res.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    const expose = new Set(
      (headers.get('Access-Control-Expose-Headers') ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    );
    expose.add('Mcp-Session-Id');
    expose.add('WWW-Authenticate');
    headers.set('Access-Control-Expose-Headers', [...expose].join(', '));

    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  };
}
