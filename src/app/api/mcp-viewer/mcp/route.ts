/**
 * VIEWER remote MCP server — READ ONLY.
 *
 *   Public URL : https://cveeez-dashboard.vercel.app/api/mcp-viewer/mcp
 *   Guarded by : Authorization: Bearer <MCP_VIEWER_TOKEN>  (or an OAuth access token
 *                minted for the 'viewer' role — see src/lib/mcp/oauth.ts)
 *
 * INVARIANT: this server must NEVER gain a tool that creates, updates or deletes anything.
 * It is the connection handed to people who should be able to look but not touch, and its
 * safety comes from the write tools being absent from tools/list — not from a runtime
 * check inside a tool. Write tools are registered only for role === 'admin' in
 * src/lib/mcp/server.ts; if you need a mutation, add it to the admin server instead.
 *
 * The file path matters: mcp-handler serves the transport at basePath + '/mcp', and
 * basePath is '/api/mcp-viewer' (set in src/lib/mcp/server.ts).
 */

import { buildMcpRoute } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const handler = buildMcpRoute('viewer');

// POST is the only method that does anything — it carries every JSON-RPC message.
// GET exists so mcp-handler can return the spec-compliant 405 (SSE is disabled), and
// OPTIONS is answered by the bearer wrapper as a CORS preflight.
export { handler as POST, handler as GET, handler as OPTIONS };
