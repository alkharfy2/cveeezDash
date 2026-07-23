/**
 * ADMIN remote MCP server — READ + WRITE + DELETE.
 *
 *   Public URL : https://cveeez-dashboard.vercel.app/api/mcp-admin/mcp
 *   Guarded by : Authorization: Bearer <MCP_ADMIN_TOKEN>  (or an OAuth access token
 *                minted for the 'admin' role — see src/lib/mcp/oauth.ts)
 *
 * This endpoint reaches Firestore through the Admin SDK, which bypasses firestore.rules.
 * The token is the ONLY thing standing between the internet and the production database:
 * treat MCP_ADMIN_TOKEN as a root credential and rotate it if it is ever exposed.
 *
 * The file path matters: mcp-handler serves the transport at basePath + '/mcp', and
 * basePath is '/api/mcp-admin' (set in src/lib/mcp/server.ts).
 */

import { buildMcpRoute } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const handler = buildMcpRoute('admin');

// POST is the only method that does anything — it carries every JSON-RPC message.
// GET exists so mcp-handler can return the spec-compliant 405 (SSE is disabled), and
// OPTIONS is answered by the bearer wrapper as a CORS preflight.
export { handler as POST, handler as GET, handler as OPTIONS };
