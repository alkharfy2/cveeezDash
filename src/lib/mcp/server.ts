/**
 * Shared factory for the two remote MCP servers exposed by this dashboard.
 *
 *   admin  -> https://cveeez-dashboard.vercel.app/api/mcp-admin/mcp   (read + write + delete)
 *   viewer -> https://cveeez-dashboard.vercel.app/api/mcp-viewer/mcp  (read only)
 *
 * Both roles share ONE code path; the only difference is that the admin role additionally
 * registers the mutating tools. The viewer server must therefore advertise zero mutating
 * tools in `tools/list` — a client that cannot see a write tool cannot call one, and the
 * bearer guard in ./auth.ts independently refuses an admin token on the viewer endpoint
 * (and vice versa).
 */

import { createMcpHandler } from 'mcp-handler';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { McpRole } from './oauth';
import { withMcpBearer } from './auth';
import { registerGenericTools } from './generic-tools';
import { registerReadTools } from './read-tools';
import { registerMediaReadTools, registerMediaSendTools } from './media-tools';
import { registerReplyTools } from './reply-tools';
import { registerWriteTools } from './write-tools';

type McpRouteHandler = (req: Request) => Promise<Response>;

/**
 * Instructions shipped to the client during `initialize`. Claude reads this before it
 * reads any tool description, so it is the cheapest place to prevent bad first moves
 * (guessing collection names, blind field filters, assuming delete is permanent).
 */
function instructionsFor(role: McpRole): string {
  const base = [
    'This server exposes the live Firestore database behind cveeez, an Arabic CV/résumé-writing business.',
    'It holds WhatsApp and Messenger conversations with customers, sales and design tasks, employees, payments and payroll, and AI-automation settings.',
    'Always call list_collections first, then describe_collection for the collection you picked, BEFORE composing any generic query — collection ids, field names and the composite indexes that exist are all discoverable there, and guessing them wastes calls.',
    'Results are paginated: pass a limit (default 25, max 200) and feed nextCursor back as cursor for the next page; soft-deleted documents (deleted === true) are hidden unless you pass includeDeleted.',
  ];

  if (role === 'admin') {
    base.push(
      'This is the ADMIN server: it can write and delete. Deletion defaults to a SOFT delete (it sets deleted: true and leaves the document in place) — only ask for a hard delete when the user has explicitly and unambiguously asked for permanent removal.',
      'Some collections and fields are locked against writes on purpose; the tools will tell you why rather than silently succeeding.',
    );
  } else {
    base.push(
      'This is the viewer server: it has no general-purpose write or delete tools, so it cannot create, update or delete arbitrary records. If the user asks for a data change, explain that this connection cannot edit the database.',
    );
  }

  base.push(
    'The one customer-facing action available here is send_reply, which sends a REAL WhatsApp message to a real customer (and logs that reply on the conversation). It cannot be undone. Only call it after showing the user the exact text and getting their go-ahead, and send one message at a time — never blast many conversations unattended.',
  );

  base.push(
    'Files: the read tools list_media_files, get_task_files and get_conversation_files return PUBLIC download links (get_task_files can include sensitive files such as the client\'s original CV and payment screenshots); send_media sends a REAL file to a real customer (irreversible — show it first, get approval, one at a time); and upload_media_from_url / upload_media_from_data bring a new file into the library so it can then be sent.',
  );

  return base.join(' ');
}

function createHandler(role: McpRole): McpRouteHandler {
  const handler = createMcpHandler(
    (server: McpServer) => {
      // Read + discovery tools exist on BOTH servers.
      registerReadTools(server);
      registerMediaReadTools(server);
      registerGenericTools(server, role);

      // send_reply (messages a real customer) is deliberately on BOTH servers per the
      // owner's decision — so the viewer token can also reply. It is the one exception
      // to "viewer = read-only"; the tool itself is guarded (opt-out refusal, replies to
      // existing threads only, per-send human confirmation).
      registerReplyTools(server, role);

      // File send + library upload tools, likewise on BOTH servers (owner-approved). send_media
      // is the file counterpart of send_reply (real, irreversible, guarded the same way); the
      // upload_* tools ingest a file into our R2 media library so it can then be sent.
      registerMediaSendTools(server, role);

      // Mutating tools exist ONLY on the admin server. Do not "simplify" this by
      // registering them and checking the role inside each callback — the whole point
      // is that the viewer's tools/list contains nothing that can mutate data.
      if (role === 'admin') {
        registerWriteTools(server);
      }
    },
    {
      serverInfo: {
        name: role === 'admin' ? 'cveeez-admin' : 'cveeez-viewer',
        version: '1.0.0',
      },
      instructions: instructionsFor(role),
    },
    {
      // CRITICAL — and it fails SILENTLY (404 / "server not found" in the client) when
      // wrong: mcp-handler serves the streamable-HTTP transport at `basePath + '/mcp'`.
      // That is exactly why the route files live at src/app/api/mcp-<role>/mcp/route.ts.
      // basePath must be the directory ABOVE the /mcp segment, with no trailing slash.
      basePath: role === 'admin' ? '/api/mcp-admin' : '/api/mcp-viewer',

      // SSE is deprecated by the MCP spec (2025-03-26) and is the ONLY feature that
      // needs Redis for cross-request event replay. With it disabled, no redisUrl is
      // required and no Redis connection is ever opened — do not add one back.
      disableSse: true,

      maxDuration: 60,
      verboseLogs: false,
    },
  );

  // The bearer guard also answers the CORS preflight, so OPTIONS never reaches mcp-handler.
  return withMcpBearer(role, handler);
}

/**
 * Memoised per role so a cold start builds only the server that was actually called,
 * and warm invocations reuse it instead of re-registering every tool on each request.
 */
const handlers = new Map<McpRole, McpRouteHandler>();

export function buildMcpRoute(role: McpRole): McpRouteHandler {
  const cached = handlers.get(role);
  if (cached) return cached;

  const created = createHandler(role);
  handlers.set(role, created);
  return created;
}
