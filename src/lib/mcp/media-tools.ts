import { assertRecipientNotSuppressed } from '@/lib/gateway/suppression';
import { sendCustomerWahaText, sendCustomerWahaMedia } from '@/lib/gateway/customer-send';
import { createMcpVisibilityChecker } from './sanad-policy';
import { assertMcpDocumentId } from './registry';
/**
 * MCP FILE / MEDIA tools — reading customer + task files, sending real files to real
 * customers, and bringing a new file "in on the spot".
 *
 * Registered on BOTH the admin and viewer servers (owner-approved), exactly like
 * reply-tools.ts. Consequences to keep in mind:
 * - Every file URL this project stores is a PUBLIC, permanent Cloudflare R2 URL (base =
 *   NEXT_PUBLIC_R2_PUBLIC_URL). Nothing is signed. So the READ tools here just return the
 *   stored `r2Url` verbatim as a download link — anyone with the link can open the file.
 *   That is why get_task_files / get_conversation_files can surface SENSITIVE material
 *   (a client's original CV, payment screenshots showing names + amounts): the sensitivity
 *   lives in the file, not in any access token. The tool descriptions say so; treat the
 *   links accordingly.
 * - send_media is the file counterpart of send_reply: it delivers a REAL file to a REAL
 *   customer, immediately and irreversibly, through the exact same lib send/save functions
 *   the dashboard uses. Putting it on the viewer server means the "viewer" token can also
 *   send files — it is no longer a pure read-only credential (same trade-off as send_reply).
 *   It shares reply-tools' guards (opt-out refusal, reply-to-existing-thread-only, the one
 *   shared 15/min rate backstop in send-shared.ts) so text + file sends are rate-limited
 *   together.
 * - MCP transports can't carry raw binaries, so the two upload_* tools ingest a file into
 *   our own R2 (media_library) — one from a public URL, one from inline base64. Ingest from
 *   a URL is an SSRF surface (the server fetches an attacker-influenced address), so
 *   upload_media_from_url refuses non-http(s), any loopback/private/link-local literal, and
 *   any hostname that RESOLVES to one, caps the download at 16MB, does not follow redirects,
 *   and enforces a content-type allowlist. send_media's mediaUrl is likewise restricted to
 *   our own R2 origin (the same SSRF guard /api/waha/send-media uses).
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { lookup as dnsLookup, type LookupOptions } from 'node:dns';
import { Agent as UndiciAgent } from 'undici';
import { PutObjectCommand } from '@aws-sdk/client-s3';

import { getAdminDb } from '@/lib/firebase-admin';
import { McpToolError } from './errors';
import { guarded } from './serialize';
import type { McpRole } from './oauth';
import {
  MCP_SENDER,
  MCP_SENDER_NAME,
  rateGuard,
  digitsOnly,
  loadConversation,
  saveAfterSend,
  SAVE_FAILED_WARNING,
} from './send-shared';
import { getMediaLibraryItem, listMediaLibrary, addMediaLibraryItem } from '@/lib/media-library';
import { listMediaFolders, refreshFolderMeta } from '@/lib/gateway/media-folders';
import { r2Client, R2_PUBLIC_URL, R2_BUCKET } from '@/lib/r2';
import { normalizePhoneForConversationId } from '@/lib/gateway/normalize';

// ────────────────────────────────────────────────────────────────────────────
// Small module-private helpers
// ────────────────────────────────────────────────────────────────────────────

/** Normalise a caller limit: missing/invalid → `def`, otherwise floored + capped at `max`. */
function capNum(v: number | undefined, def: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) return def;
  return Math.min(Math.floor(v), max);
}

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', wav: 'audio/wav', amr: 'audio/amr',
};
const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/3gpp': '3gp',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/amr': 'amr',
};

/** Best-effort mime from a URL's file extension; `application/octet-stream` when unknown. */
function inferMimeFromUrl(url: string): string {
  const ext = url.split('?')[0].split('#')[0].split('.').pop()?.toLowerCase() || '';
  return EXT_TO_MIME[ext] || 'application/octet-stream';
}

/** File extension for an R2 key from a mime; `bin` when unknown. */
function extFromMime(mime: string): string {
  return MIME_TO_EXT[mime.toLowerCase()] || 'bin';
}

/** Map a mime to the WhatsApp media type the send helpers expect. */
function mimeToWaType(mime: string): 'image' | 'video' | 'audio' | 'document' {
  const m = mime.toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

/**
 * Content-type allowlist for INGEST (both upload tools): images, PDF, video, audio.
 * SVG is excluded on purpose: it can carry inline <script>, and every stored object
 * lives on a public R2 origin that would then serve it as active content (stored XSS).
 */
function isAllowedUploadMime(mime: string): boolean {
  const m = mime.toLowerCase().trim();
  if (m === 'image/svg+xml' || m === 'image/svg') return false;
  return m.startsWith('image/') || m === 'application/pdf' || m.startsWith('video/') || m.startsWith('audio/');
}

/** Last path segment of a URL as a filename; `file` when there is none. */
function basename(url: string): string {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '') || 'file';
  } catch {
    return url.split('?')[0].split('/').filter(Boolean).pop() || 'file';
  }
}

// ── SSRF guard for upload_media_from_url ─────────────────────────────────────

/** True for an IPv4 literal in a loopback / private / link-local range (or malformed). */
function ipv4Blocked(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true;                         // 0.0.0.0/8
  if (a === 10) return true;                        // 10.0.0.0/8 private
  if (a === 127) return true;                       // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;          // 169.254.0.0/16 link-local (incl. 169.254.169.254 metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true;          // 192.168.0.0/16 private
  return false;
}

/**
 * Extract an embedded IPv4 from an IPv6 string, in BOTH the dotted form
 * (`::ffff:169.254.169.254`) and the hex form Node's WHATWG URL normalizes to
 * (`::ffff:a9fe:a9fe`, and NAT64 `64:ff9b::a9fe:a9fe`). Returns null when none.
 */
function embeddedV4(s6: string): string | null {
  const dotted = s6.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  // Two trailing 16-bit hex groups encode the v4, but only for the mapped/embedded
  // prefixes — never for an ordinary global address like 2001:db8::a9fe:a9fe.
  if (s6.includes('::ffff:') || s6.startsWith('64:ff9b:') || s6.startsWith('::')) {
    const hex = s6.match(/:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      }
    }
  }
  return null;
}

/** True for an IPv6 literal that is loopback / unspecified / ULA (fc00::/7) / link-local (fe80::/10) / embeds a blocked v4. */
function ipv6Blocked(ip: string): boolean {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]; // strip brackets + zone id
  if (s === '::1' || s === '::') return true;
  const v4 = embeddedV4(s);                                                         // dotted OR hex-mapped
  if (v4 && ipv4Blocked(v4)) return true;
  if (s.startsWith('fc') || s.startsWith('fd')) return true;                         // fc00::/7 ULA
  if (s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return true; // fe80::/10
  return false;
}

/** True for an IP literal (either family) that must not be fetched. Non-IPs are blocked. */
function ipBlocked(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return ipv4Blocked(ip);
  if (kind === 6) return ipv6Blocked(ip);
  return true;
}

/**
 * Validate a fetch target: http(s) only, and neither the host literal nor ANY address it
 * resolves to may be loopback/private/link-local. Returns the parsed URL, or throws.
 */
async function assertPublicHttpUrl(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new McpToolError('url is not a valid URL.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new McpToolError('url must use http or https.');
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) {
    throw new McpToolError('Refusing to fetch localhost (SSRF guard).');
  }
  if (isIP(host)) {
    if (ipBlocked(host)) throw new McpToolError('Refusing to fetch a private/loopback/link-local address (SSRF guard).');
    return u;
  }
  let addrs: Array<{ address: string }>;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new McpToolError(`Could not resolve host "${host}".`);
  }
  if (addrs.length === 0) throw new McpToolError(`Host "${host}" did not resolve.`);
  for (const a of addrs) {
    if (ipBlocked(a.address)) {
      throw new McpToolError('Host resolves to a private/loopback/link-local address (SSRF guard).');
    }
  }
  return u;
}

/**
 * Dispatcher that re-validates the resolved IP AT CONNECTION TIME. `assertPublicHttpUrl`
 * resolves-and-checks before the fetch, but fetch would resolve again independently — a
 * DNS-rebinding attacker can return a public IP to the first lookup and a private one to
 * the second. Validating inside `connect.lookup` closes that TOCTOU: the address the
 * socket actually connects to is the one we check, and a blocked address aborts the connect.
 */
type LookupAddr = { address: string; family: number };
const ssrfDispatcher = new UndiciAgent({
  connect: {
    // undici calls this with `all: true` and expects the ARRAY callback form
    // `(err, addresses[])`; returning a single address yields "Invalid IP address".
    lookup: (
      hostname: string,
      options: LookupOptions,
      cb: (err: Error | null, addresses: LookupAddr[]) => void,
    ) => {
      dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return cb(err, []);
        const list = (Array.isArray(addresses) ? addresses : []) as LookupAddr[];
        if (list.length === 0) return cb(new Error('host did not resolve'), []);
        for (const a of list) {
          if (ipBlocked(a.address)) return cb(new Error('SSRF: resolves to a blocked address'), []);
        }
        cb(null, list);
      });
    },
  },
});

/** Download a URL with a hard byte cap, NO redirect-following, and connect-time IP validation (SSRF). */
async function downloadCapped(url: string, capBytes: number): Promise<{ buffer: Buffer; contentType: string | null }> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: 'error', dispatcher: ssrfDispatcher } as RequestInit & { dispatcher: unknown });
  } catch {
    throw new McpToolError('Fetch failed (blocked address, redirect, or network error). Pass a direct public URL to the file.');
  }
  if (!res.ok) throw new McpToolError(`Fetch failed: HTTP ${res.status}.`);
  const cl = res.headers.get('content-length');
  if (cl && Number(cl) > capBytes) {
    throw new McpToolError(`File is ${cl} bytes, over the ${capBytes}-byte cap.`);
  }
  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() || null;

  const reader = res.body?.getReader();
  if (!reader) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > capBytes) throw new McpToolError(`File exceeds the ${capBytes}-byte cap.`);
    return { buffer: Buffer.from(ab), contentType };
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > capBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new McpToolError(`File exceeds the ${capBytes}-byte cap.`);
      }
      chunks.push(Buffer.from(value));
    }
  }
  return { buffer: Buffer.concat(chunks), contentType };
}

/**
 * Put a buffer into R2 under a `media-library/…` key and create the matching `media_library`
 * doc (mirrors /api/media-library/upload). Shared by both upload tools. Returns the id + link.
 */
async function ingestToR2(input: {
  buffer: Buffer;
  mimeType: string;
  name: string;
  tags?: string[];
  scope?: string;
  folderId?: string;
}): Promise<{ id: string; name: string; downloadUrl: string; mimeType: string; sizeBytes: number }> {
  getAdminDb(); // ensure the admin app is initialized before the media-library lib touches Firestore
  const ext = extFromMime(input.mimeType);
  const r2Key = `media-library/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  await r2Client.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: r2Key,
      Body: input.buffer,
      ContentType: input.mimeType,
      CacheControl: 'public, max-age=31536000',
    }),
  );
  const r2Url = `${R2_PUBLIC_URL}/${r2Key}`;
  const tags = Array.isArray(input.tags)
    ? input.tags.filter((t) => typeof t === 'string' && t.length > 0 && t.length <= 40).slice(0, 10)
    : [];
  const scope = (input.scope || 'global').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'global';
  const folderId = input.folderId
    ? input.folderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || undefined
    : undefined;
  const id = await addMediaLibraryItem({
    name: input.name,
    tags,
    r2Url,
    r2Key,
    mimeType: input.mimeType,
    sizeBytes: input.buffer.length,
    uploadedBy: 'mcp',
    uploadedByName: MCP_SENDER_NAME,
    brandScope: scope,
    // Firestore rejects an explicit `undefined`, so only include folderId when set.
    ...(folderId ? { folderId } : {}),
  });
  // Keep a catalog folder's cover/count current, exactly like the dashboard upload route.
  if (folderId) {
    try { await refreshFolderMeta(folderId); } catch { /* best-effort */ }
  }
  return { id, name: input.name, downloadUrl: r2Url, mimeType: input.mimeType, sizeBytes: input.buffer.length };
}

const MSG_COLLECTIONS: Record<'official' | 'sales' | 'gateway' | 'messenger', string> = {
  official: 'whatsapp_messages',
  sales: 'sales_whatsapp_messages',
  gateway: 'gateway_messages',
  messenger: 'messenger_messages',
};

const MEDIA_TYPES = new Set(['image', 'document', 'audio', 'video']);

/** Coerce an unknown Firestore field to a string[] of only its string members. */
function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

// ────────────────────────────────────────────────────────────────────────────
// READ tools (both servers)
// ────────────────────────────────────────────────────────────────────────────

export function registerMediaReadTools(server: McpServer): void {
  server.registerTool(
    'list_media_files',
    {
      title: 'List media-library files',
      description:
        'List reusable files in the shared media library (samples, CV templates, catalog images, brand assets). ' +
        'Returns a PUBLIC, permanent R2 downloadUrl for each item that anyone can open. ' +
        'scope: "global" (default, the official shared library) or a gateway brand id for a brand-private library. ' +
        'folderId: list exactly one catalog folder\'s items (see list_media_folders); omit for the loose/flat items of the scope. ' +
        'These are library assets you can attach to a reply with send_media (pass the returned id as mediaLibraryId).',
      inputSchema: {
        scope: z.string().optional().describe('Library scope: "global" (default) or a gateway brand id.'),
        folderId: z.string().optional().describe('A catalog folder id to list only that folder\'s items. Omit for loose items.'),
        limit: z.number().int().optional().describe('Max items to return. Default 100, max 200.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ scope, folderId, limit }) =>
      guarded(async () => {
        getAdminDb(); // force admin-app init before the media-library lib reads Firestore
        const effScope = (scope || 'global').trim() || 'global';
        const effFolder = folderId?.trim() || undefined;
        // NOTE: media_library items are ARCHIVED, never deleted (Oct 2026); listMediaLibrary already
        // drops archived ones. Using the lib list fn avoids duplicating its scope/folder/legacy-window
        // query logic and that filter.
        const items = await listMediaLibrary(effScope, effFolder);
        const cap = capNum(limit, 100, 200);
        const rows = items.slice(0, cap).map((it) => ({
          id: it.id,
          name: it.name,
          tags: it.tags,
          downloadUrl: it.r2Url,
          mimeType: it.mimeType,
          sizeBytes: it.sizeBytes,
          folderId: it.folderId ?? null,
          brandScope: it.brandScope ?? 'global',
          uploadedByName: it.uploadedByName,
          createdAt: it.createdAt ? new Date(it.createdAt).toISOString() : null,
        }));
        return { scope: effScope, folderId: effFolder ?? null, count: rows.length, totalMatched: items.length, items: rows };
      }),
  );

  server.registerTool(
    'list_media_folders',
    {
      title: 'List media-library catalog folders',
      description:
        'List the catalog folders ("models") of the media library for a scope. Each folder groups related library items; ' +
        'pass its id as folderId to list_media_files to see its contents. coverUrl (public R2) is the folder\'s first item.',
      inputSchema: {
        scope: z.string().optional().describe('Library scope: "global" (default) or a gateway brand id.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ scope }) =>
      guarded(async () => {
        getAdminDb();
        const effScope = (scope || 'global').trim() || 'global';
        const folders = await listMediaFolders(effScope);
        return {
          scope: effScope,
          count: folders.length,
          folders: folders.map((f) => ({
            id: f.id,
            name: f.name,
            brandScope: f.brandScope,
            coverUrl: f.coverUrl,
            itemCount: f.itemCount,
            createdAt: f.createdAt ? new Date(f.createdAt).toISOString() : null,
          })),
        };
      }),
  );

  server.registerTool(
    'get_task_files',
    {
      title: 'Get all files attached to a task',
      description:
        '⚠️ RETURNS SENSITIVE FILES. Collects every file on one task/order as PUBLIC, permanent R2 download links: the ' +
        'delivered CV(s) and delivery link, the CVs produced for the client, the CLIENT\'S ORIGINAL uploaded CV (personal data), ' +
        'certificates, images, PAYMENT SCREENSHOTS (deposit + balance — these can show the payer\'s name and the amount), and any ' +
        'files attached to task comments. The links are unsigned and openable by anyone who has them — only share with authorized staff. ' +
        'Refuses if the task does not exist or is deleted.',
      inputSchema: {
        taskId: z.string().min(1).describe('Firestore document id of the task (tasks/{taskId}).'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ taskId }) =>
      guarded(async () => {
        const id = assertMcpDocumentId(taskId).trim();
        if (!id) throw new McpToolError('taskId is required.');
        const db = getAdminDb();
        const snap = await db.collection('tasks').doc(id).get();
        if (!snap.exists) throw new McpToolError(`No task "${id}".`);
        const data = (snap.data() ?? {}) as Record<string, unknown>;
        if (data.deleted === true) throw new McpToolError(`Task "${id}" is deleted.`);

        const commentSnap = await db.collection('taskComments').where('taskId', '==', id).limit(200).get();
        const commentAttachments: Array<Record<string, unknown>> = [];
        for (const c of commentSnap.docs) {
          const cd = c.data() as Record<string, unknown>;
          const atts = Array.isArray(cd.attachments) ? cd.attachments : [];
          for (const a of atts) {
            if (a && typeof a === 'object') {
              const ao = a as Record<string, unknown>;
              commentAttachments.push({
                commentId: c.id,
                url: typeof ao.url === 'string' ? ao.url : null,
                name: typeof ao.name === 'string' ? ao.name : null,
                type: typeof ao.type === 'string' ? ao.type : null,
              });
            }
          }
        }

        return {
          taskId: id,
          clientName: typeof data.clientName === 'string' ? data.clientName : null,
          deliverables: {
            urls: stringArray(data.deliveryUrls),
            link: typeof data.deliveryLink === 'string' ? data.deliveryLink : null,
          },
          producedCvs: stringArray(data.cvUrls),
          clientOldCv: stringArray(data.oldCvUrls),
          certificates: stringArray(data.certificatesUrls),
          images: stringArray(data.imagesUrls),
          paymentProofs: {
            deposit: stringArray(data.payment1Urls),
            balance: stringArray(data.payment2Urls),
          },
          commentAttachments,
          note:
            'All URLs are public, permanent Cloudflare R2 links — open them directly to download. ' +
            'Includes sensitive files (the client\'s original CV and payment screenshots); share only with authorized staff.',
        };
      }),
  );

  server.registerTool(
    'get_conversation_files',
    {
      title: 'List files shared in a conversation',
      description:
        'List the media (image/document/audio/video) messages of one conversation, newest first, each with a download link. ' +
        'channel maps to the messages collection (official/sales/gateway/messenger). downloadUrl is a PUBLIC R2 link where one exists. ' +
        'Caveats returned per item: INBOUND media on the SALES number is not re-hosted (only a Meta mediaId exists) → available:false; ' +
        'INBOUND Messenger media is a Meta CDN url that can expire → staleWarning:true. A URL is never fabricated. ' +
        'Only the most recent messages are scanned, so very old files may not appear.',
      inputSchema: {
        channel: z
          .enum(['official', 'sales', 'gateway', 'messenger'])
          .describe('Which inbox: official (Meta WA), sales (PromptMaster WA), gateway (WAHA), or messenger (Facebook).'),
        conversationId: z
          .string()
          .min(1)
          .describe('The conversation id (official/sales = phone digits, gateway = "session__phone", messenger = PSID).'),
        limit: z.number().int().optional().describe('Max media items to return. Default 50, max 100.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ channel, conversationId, limit }) =>
      guarded(async () => {
        const db = getAdminDb();
        const cid = conversationId.trim();
        if (!cid) throw new McpToolError('conversationId is required.');
        const collection = MSG_COLLECTIONS[channel];
        const cap = capNum(limit, 50, 100);
        const scanWindow = Math.min(Math.max(cap, 50) * 3, 300);

        const snap = await db
          .collection(collection)
          .where('conversationId', '==', cid)
          .orderBy('timestamp', 'desc')
          .limit(scanWindow)
          .get();

        const items: Array<Record<string, unknown>> = [];
        const visible = createMcpVisibilityChecker();
        for (const doc of snap.docs) {
          if (items.length >= cap) break;
          const d = doc.data() as Record<string, unknown>;
          if (channel === 'gateway' && !await visible(doc)) continue;
          const type = typeof d.type === 'string' ? d.type : '';
          if (!MEDIA_TYPES.has(type)) continue;
          const direction = typeof d.direction === 'string' ? d.direction : '';
          const content = (d.content ?? {}) as Record<string, unknown>;
          const mediaUrl = typeof content.mediaUrl === 'string' ? content.mediaUrl : null;
          const timestamp = d.timestamp ?? null;

          // Inbound sales media is never copied to R2 — only a Meta mediaId exists.
          if (channel === 'sales' && direction === 'inbound' && !mediaUrl) {
            items.push({
              messageId: doc.id,
              type,
              direction,
              available: false,
              reason: 'inbound sales media is not re-hosted',
              mediaId: typeof content.mediaId === 'string' ? content.mediaId : null,
              timestamp,
            });
            continue;
          }

          const row: Record<string, unknown> = {
            messageId: doc.id,
            type,
            direction,
            downloadUrl: mediaUrl,
            fileName: typeof content.fileName === 'string' ? content.fileName : null,
            mimeType: typeof content.mimeType === 'string' ? content.mimeType : null,
            caption: typeof content.caption === 'string' ? content.caption : null,
            timestamp,
          };
          // Inbound Messenger media urls are Meta CDN links that can expire.
          if (
            channel === 'messenger' &&
            direction === 'inbound' &&
            mediaUrl &&
            !(R2_PUBLIC_URL && mediaUrl.startsWith(R2_PUBLIC_URL))
          ) {
            row.staleWarning = true;
          }
          items.push(row);
        }

        return {
          channel,
          collection,
          conversationId: cid,
          count: items.length,
          scannedMessages: snap.size,
          scanWindow,
          items,
        };
      }),
  );
}

// ────────────────────────────────────────────────────────────────────────────
// SEND + UPLOAD tools (both servers)
// ────────────────────────────────────────────────────────────────────────────

export function registerMediaSendTools(server: McpServer, role: McpRole): void {
  server.registerTool(
    'send_media',
    {
      title: 'Send a file to a customer',
      description:
        '⚠️ SENDS A REAL FILE TO A REAL CUSTOMER, IMMEDIATELY AND IRREVERSIBLY. ' +
        'Send exactly ONE file per call, and always show the user the file (or its download link) and the caption and get their go-ahead before calling this. ' +
        'It attaches to an EXISTING conversation only (the recipient is read from the thread; you cannot message an arbitrary number). ' +
        'channel: "official" = main Meta WhatsApp, "sales" = PromptMaster WhatsApp, "gateway" = a moderator\'s WAHA number (Messenger is not supported). ' +
        'Provide EXACTLY ONE source: mediaLibraryId (from list_media_files) OR mediaUrl (must be one of our own public R2 URLs — to send an external file, ingest it first with upload_media_from_url). ' +
        'The file type is inferred from its mime (image/document/video/audio); pass `type` to override. Caption is optional. ' +
        'Refuses if the customer has opted out. The send is logged on the thread exactly like a moderator attaching a file from the chat panel.',
      inputSchema: {
        channel: z
          .enum(['official', 'sales', 'gateway'])
          .describe('Which channel the conversation is on: official, sales, or gateway (Messenger is not supported).'),
        conversationId: z
          .string()
          .min(1)
          .describe('The conversation id for this channel (official/sales = phone digits, gateway = "session__phone").'),
        mediaLibraryId: z
          .string()
          .optional()
          .describe('Id of a media_library item to send (from list_media_files). Provide this OR mediaUrl, not both.'),
        mediaUrl: z
          .string()
          .optional()
          .describe('A public R2 URL (must start with NEXT_PUBLIC_R2_PUBLIC_URL) to send. Provide this OR mediaLibraryId, not both.'),
        mimeType: z.string().optional().describe('Override the mime type (used with mediaUrl when it cannot be inferred from the URL).'),
        fileName: z.string().optional().describe('Override the filename shown to the customer (mainly for documents).'),
        caption: z.string().max(1024).optional().describe('Optional caption / message shown with the file (ignored for audio).'),
        type: z
          .enum(['image', 'document', 'video', 'audio'])
          .optional()
          .describe('Force the media type instead of inferring it from the mime.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ channel, conversationId, mediaLibraryId, mediaUrl, mimeType, fileName, caption, type }) =>
      guarded(async () => {
        const hasLib = typeof mediaLibraryId === 'string' && mediaLibraryId.trim().length > 0;
        const hasUrl = typeof mediaUrl === 'string' && mediaUrl.trim().length > 0;
        if (hasLib === hasUrl) {
          throw new McpToolError('Provide EXACTLY ONE of mediaLibraryId or mediaUrl.');
        }
        const cid = conversationId.trim();
        if (!cid) throw new McpToolError('conversationId is required.');

        // Resolve the source file (url + mime + filename).
        let url: string;
        let srcMime: string;
        let srcName: string;
        if (hasLib) {
          const item = await getMediaLibraryItem((mediaLibraryId as string).trim());
          if (!item) throw new McpToolError(`No media library item "${mediaLibraryId}". Use list_media_files to find one.`);
          url = item.r2Url;
          srcMime = item.mimeType || inferMimeFromUrl(url);
          srcName = item.name || basename(url);
        } else {
          const raw = (mediaUrl as string).trim();
          const base = (process.env.NEXT_PUBLIC_R2_PUBLIC_URL || '').trim();
          if (!base || !raw.startsWith(`${base}/`)) {
            throw new McpToolError(
              'mediaUrl must be one of our own public R2 URLs (starts with NEXT_PUBLIC_R2_PUBLIC_URL). ' +
                'To send an external file, ingest it first with upload_media_from_url, then send the returned item.',
            );
          }
          url = raw;
          srcMime = (mimeType && mimeType.trim()) || inferMimeFromUrl(url);
          srcName = (fileName && fileName.trim()) || basename(url);
        }
        const mediaType: 'image' | 'video' | 'audio' | 'document' = type ?? mimeToWaType(srcMime);
        const cap = caption?.trim() ? caption.trim() : undefined;

        rateGuard();

        if (channel === 'official') {
          const { data } = await loadConversation('whatsapp_conversations', cid);
          const to = digitsOnly(data.clientPhone) || digitsOnly(cid);
          if (to.length < 10) throw new McpToolError(`Conversation "${cid}" has no valid recipient phone.`);

          const clientName = typeof data.clientName === 'string' ? data.clientName : undefined;

          const api = await import('@/lib/whatsapp-api');
          const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');
          let waMessageId: string;
          if (mediaType === 'image') {
            await assertRecipientNotSuppressed({ collection: 'whatsapp_conversations', conversationId: cid });
            waMessageId = await api.sendImageMessage(to, url, cap);
          } else if (mediaType === 'document') {
            await assertRecipientNotSuppressed({ collection: 'whatsapp_conversations', conversationId: cid });
            waMessageId = await api.sendDocumentMessage(to, url, srcName, cap);
          } else {
            // Meta won't fetch video/audio by link — upload the bytes then send by id.
            // (filename only matters for documents, which are sent by-link above.)
            const r = await fetch(url, { redirect: 'error' });
            if (!r.ok) throw new McpToolError(`Could not fetch the media from R2 (HTTP ${r.status}).`);
            const buf = Buffer.from(await r.arrayBuffer());
            const mediaId = await api.uploadMedia(buf, srcMime, srcName);
            // WhatsApp rejects a caption on audio — mirror the gateway path and drop it.
            await assertRecipientNotSuppressed({ collection: 'whatsapp_conversations', conversationId: cid });
            waMessageId = await api.sendMediaByIdMessage(to, mediaType, mediaId, {
              caption: mediaType === 'audio' ? undefined : cap,
            });
          }
          const logged = await saveAfterSend(
            () =>
              saveOutboundMessage({
                to,
                type: mediaType,
                content: { mediaUrl: url, mimeType: srcMime, fileName: srcName, caption: cap },
                waMessageId,
                sentBy: MCP_SENDER,
                clientName,
              }),
            'official media',
          );
          return {
            sent: true,
            channel,
            conversationId: cid,
            to,
            mediaType,
            downloadUrl: url,
            providerMessageId: waMessageId,
            sentAt: new Date().toISOString(),
            logged,
            ...(logged ? {} : { warning: SAVE_FAILED_WARNING }),
            note: 'Delivered the file on the official Meta WhatsApp number and logged it on the thread.',
          };
        }

        if (channel === 'sales') {
          const { data } = await loadConversation('sales_whatsapp_conversations', cid);
          const to = digitsOnly(data.clientPhone) || digitsOnly(cid);
          if (to.length < 10) throw new McpToolError(`Conversation "${cid}" has no valid recipient phone.`);

          const clientName = typeof data.clientName === 'string' ? data.clientName : undefined;

          const api = await import('@/lib/whatsapp-sales-api');
          const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');
          let waMessageId: string;
          if (mediaType === 'image') {
            await assertRecipientNotSuppressed({ collection: 'sales_whatsapp_conversations', conversationId: cid });
            waMessageId = await api.salesSendImageMessage(to, url, cap);
          } else if (mediaType === 'document') {
            await assertRecipientNotSuppressed({ collection: 'sales_whatsapp_conversations', conversationId: cid });
            waMessageId = await api.salesSendDocumentMessage(to, url, srcName, cap);
          } else {
            const r = await fetch(url, { redirect: 'error' });
            if (!r.ok) throw new McpToolError(`Could not fetch the media from R2 (HTTP ${r.status}).`);
            const buf = Buffer.from(await r.arrayBuffer());
            const mediaId = await api.salesUploadMedia(buf, srcMime, srcName);
            // WhatsApp rejects a caption on audio — drop it (parity with the gateway path).
            await assertRecipientNotSuppressed({ collection: 'sales_whatsapp_conversations', conversationId: cid });
            waMessageId = await api.salesSendMediaById(to, mediaType, mediaId, {
              caption: mediaType === 'audio' ? undefined : cap,
            });
          }
          const logged = await saveAfterSend(
            () =>
              saveOutboundMessage({
                to,
                type: mediaType,
                content: { mediaUrl: url, mimeType: srcMime, fileName: srcName, caption: cap },
                waMessageId,
                sentBy: MCP_SENDER,
                clientName,
                line: 'promptmaster',
              }),
            'sales media',
          );
          return {
            sent: true,
            channel,
            conversationId: cid,
            to,
            mediaType,
            downloadUrl: url,
            providerMessageId: waMessageId,
            sentAt: new Date().toISOString(),
            logged,
            ...(logged ? {} : { warning: SAVE_FAILED_WARNING }),
            note: 'Delivered the file on the sales (PromptMaster) WhatsApp number and logged it on the thread.',
          };
        }

        // channel === 'gateway'
        const { data } = await loadConversation('gateway_conversations', cid);
        const session = String(data.channelNumberId ?? '');
        const phone = normalizePhoneForConversationId(typeof data.clientPhone === 'string' ? data.clientPhone : null);
        if (!session || !phone) {
          throw new McpToolError(`Gateway conversation "${cid}" is missing its session or phone.`);
        }

        const brandId = typeof data.brandId === 'string' ? data.brandId : 'unknown';
        const channelNumberDisplay = typeof data.channelNumberDisplay === 'string' ? data.channelNumberDisplay : null;

        const { saveGatewayOutboundMessage } = await import('@/lib/gateway/save');
        const providerMessageId = await sendCustomerWahaMedia({ collection: 'gateway_conversations', conversationId: cid }, session, phone, mediaType, url, srcName || `file.${mediaType}`, srcMime, cap);
        const logged = await saveAfterSend(
          () =>
            saveGatewayOutboundMessage({
              session,
              brandId,
              channelNumberDisplay,
              customerPhone: phone,
              conversationId: cid,
              text: cap || '',
              providerMessageId: providerMessageId || '',
              sentBy: MCP_SENDER,
              sentByName: MCP_SENDER_NAME,
              mediaType,
              mediaUrl: url,
              caption: cap,
              fileName: srcName,
              mimeType: srcMime,
            }),
          'gateway media',
        );
        return {
          sent: true,
          channel,
          conversationId: cid,
          to: phone,
          mediaType,
          downloadUrl: url,
          brandId,
          providerMessageId: providerMessageId ?? null,
          sentAt: new Date().toISOString(),
          logged,
          ...(logged ? {} : { warning: SAVE_FAILED_WARNING }),
          note: 'Delivered the file on the gateway (WAHA / moderator) number and logged it on the thread.',
        };
      }),
  );

  server.registerTool(
    'upload_media_from_url',
    {
      title: 'Bring a file into the library from a URL',
      description:
        'Ingest a file from a PUBLIC http(s) URL into our own media library (Cloudflare R2) and return a permanent library item + download link. ' +
        'This is how you "bring a file in on the spot" so it can then be sent with send_media (pass the returned id as mediaLibraryId). ' +
        'Works from anywhere that can hand over a public URL (e.g. a Notion-hosted file). SSRF-guarded: http/https only, no loopback/private/link-local hosts, ' +
        'redirects are not followed, 16MB max, and the content-type must be image/*, application/pdf, video/*, or audio/*.',
      inputSchema: {
        url: z.string().describe('Public http(s) URL of the file to ingest. Must be a direct link (redirects are not followed).'),
        name: z.string().min(1).describe('Human-friendly name for the library item.'),
        tags: z.array(z.string()).optional().describe('Optional tags for later search (max 10, each ≤40 chars).'),
        scope: z.string().optional().describe('Library scope: "global" (default) or a gateway brand id.'),
        folderId: z.string().optional().describe('Optional catalog folder id to place the item in.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ url, name, tags, scope, folderId }) =>
      guarded(async () => {
        const u = await assertPublicHttpUrl(url.trim());
        const { buffer, contentType } = await downloadCapped(u.toString(), 16 * 1024 * 1024);
        let mime = contentType || '';
        if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
          mime = inferMimeFromUrl(u.toString());
        }
        if (!isAllowedUploadMime(mime)) {
          throw new McpToolError(`Content-type "${mime}" is not allowed. Allowed: image/*, application/pdf, video/*, audio/*.`);
        }
        return ingestToR2({ buffer, mimeType: mime, name: name.trim(), tags, scope, folderId });
      }),
  );

  server.registerTool(
    'upload_media_from_data',
    {
      title: 'Bring a small file into the library from base64',
      description:
        'Ingest a SMALL file provided as base64 into our own media library (R2) and return a permanent library item + download link. ' +
        'For the Claude app, which can carry a file inline as base64. Decoded size must be ≤4MB and the mimeType must be image/*, application/pdf, video/*, or audio/*. ' +
        'This does NOT work from Notion (it cannot pass binaries) — use upload_media_from_url with a public URL there. After ingest, send with send_media (mediaLibraryId).',
      inputSchema: {
        base64: z.string().describe('The file bytes as base64 (a data: URI prefix is stripped if present).'),
        name: z.string().min(1).describe('Human-friendly name for the library item.'),
        mimeType: z.string().describe('The file mime type, e.g. "image/png" or "application/pdf".'),
        tags: z.array(z.string()).optional().describe('Optional tags for later search (max 10, each ≤40 chars).'),
        scope: z.string().optional().describe('Library scope: "global" (default) or a gateway brand id.'),
        folderId: z.string().optional().describe('Optional catalog folder id to place the item in.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ base64, name, mimeType, tags, scope, folderId }) =>
      guarded(async () => {
        const trimmed = base64.trim();
        const raw = /^data:/i.test(trimmed) ? trimmed.replace(/^data:[^,]*,/, '') : trimmed;
        const buffer = Buffer.from(raw, 'base64');
        if (buffer.length === 0) throw new McpToolError('base64 did not decode to any bytes.');
        if (buffer.length > 4 * 1024 * 1024) {
          throw new McpToolError(
            `Decoded file is ${buffer.length} bytes, over the 4MB cap for inline uploads. Use upload_media_from_url for larger files.`,
          );
        }
        const mime = mimeType.trim().toLowerCase();
        if (!isAllowedUploadMime(mime)) {
          throw new McpToolError(`mimeType "${mime}" is not allowed. Allowed: image/*, application/pdf, video/*, audio/*.`);
        }
        return ingestToR2({ buffer, mimeType: mime, name: name.trim(), tags, scope, folderId });
      }),
  );

  // role is accepted for symmetry with the other register* helpers; the owner deliberately
  // enabled these tools on BOTH servers (viewer included).
  void role;
}
