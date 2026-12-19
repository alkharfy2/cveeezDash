import { gatewayDedupKey } from './normalize';
import { gatewayMessageIsPrivate } from './privacy';
import { normalizeReachoutTimelock, persistReachoutTimelock, persistSendEnforcement, reachoutHoldUntil, wahaSendError } from './waha-timelock';
// WAHA REST helpers for the gateway: @lid→phone resolution (persistent cache) and
// server-side media download → R2. Phase-0 review H1/H5.
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { normalizePhoneForConversationId, isLidJid, toWahaChatId } from './normalize';
import type { WahaChatOverviewRow } from '../types/gateway-campaigns';

const WAHA_BASE = (process.env.WAHA_BASE_URL || '').trim().replace(/\/+$/, '');
const WAHA_KEY = (process.env.WAHA_API_KEY || '').trim();

export function isWahaConfigured(): boolean {
  return Boolean(WAHA_BASE && WAHA_KEY);
}

/** The deadline owns the response stream too, not just the request headers. */
async function wahaRequest(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  if (!isWahaConfigured()) throw new Error('WAHA_BASE_URL / WAHA_API_KEY not configured');
  const ctrl = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let finished = false;
  const t = setTimeout(() => {
    finished = true;
    ctrl.abort();
    bodyController?.error(new DOMException('WAHA body deadline exceeded', 'TimeoutError'));
    void reader?.cancel().catch(() => {});
  }, timeoutMs);
  try {
    const res = await fetch(`${WAHA_BASE}${path}`, { ...init, signal: ctrl.signal });
    if (!res.body) { clearTimeout(t); return res; }
    reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { bodyController = controller; },
      async pull(controller) {
        try {
          const next = await reader!.read();
          if (finished) return;
          if (next.done) { finished = true; clearTimeout(t); reader!.releaseLock(); controller.close(); }
          else controller.enqueue(next.value);
        } catch (error) { finished = true; clearTimeout(t); controller.error(error); }
      },
      cancel() { finished = true; clearTimeout(t); ctrl.abort(); void reader!.cancel().catch(() => {}); },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (error) { clearTimeout(t); throw error; }
}

async function wahaFetch(path: string, timeoutMs = 8000, extraHeaders?: Record<string, string>): Promise<Response> {
  const response = await wahaRequest(path, { headers: { 'X-Api-Key': WAHA_KEY, ...extraHeaders } }, timeoutMs);
  if (!response.ok) await response.body?.cancel(); // GET callers use the status, never the rejection body.
  return response;
}

/** Fetch the current QR as base64 (Accept: application/json → {mimetype, data}). Server-side so
 *  the API key never reaches the browser. Returns null if not in SCAN_QR_CODE / on error. */
export async function wahaGetQr(session: string): Promise<{ mimetype: string; data: string } | null> {
  try {
    const res = await wahaFetch(`/api/${encodeURIComponent(session)}/auth/qr?format=image`, 15000, {
      Accept: 'application/json',
    });
    if (!res.ok) return null;
    return (await res.json()) as { mimetype: string; data: string };
  } catch {
    return null;
  }
}

/** Screenshot of the session's WhatsApp Web page as base64 PNG, or null. Fallback for the QR:
 *  since 2026-11-24 WA Web's new «Scan to log in» page renders a QR that WEBJS never detects
 *  (devlikeapro/waha#2379) — the session loops STARTING→FAILED every ~32s and /auth/qr has
 *  nothing, but the QR is on the page. Callers must only use this while the session is NOT
 *  linked: on a WORKING session the page shows the number's chats. */
export async function wahaGetScreenshot(session: string): Promise<{ mimetype: string; data: string } | null> {
  try {
    const res = await wahaFetch(`/api/screenshot?session=${encodeURIComponent(session)}`, 15000);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 2000) return null; // blank/relaunching browser — not worth showing
    return { mimetype: res.headers.get('content-type')?.split(';')[0] || 'image/png', data: buf.toString('base64') };
  } catch {
    return null;
  }
}

async function assertRecoveryAllowed(session?: string): Promise<void> {
  const collection = getAdminDb().collection('gateway_sessions');
  const rows = session ? [(await collection.doc(session).get()).data()] : (await collection.limit(101).get()).docs.map(doc => doc.data());
  if (rows.length > 100 || rows.some(row => row?.status === 'PASSKEY_REQUIRED' || reachoutHoldUntil(row?.reachoutTimelock, Date.now()) !== null)) {
    throw new Error('WAHA recovery held: human action or enforcement expiry required');
  }
  // A missed status webhook must not let recovery disturb a currently protected number.
  const response = await wahaFetch(session ? `/api/sessions/${encodeURIComponent(session)}` : '/api/sessions?all=true');
  if (!response.ok) throw new Error('WAHA recovery state unavailable');
  const data = await response.json();
  const live = session ? [data] : Array.isArray(data) ? data : null;
  if (!live || live.length > 100) throw new Error('WAHA recovery state unavailable');
  for (const row of live) {
    const lock = normalizeReachoutTimelock(row);
    if (lock && (session || typeof row?.name === 'string')) {
      await persistReachoutTimelock(getAdminDb(), session ?? row.name, lock, Date.now());
    }
    if (!row || typeof row.status !== 'string' || row.status === 'PASSKEY_REQUIRED' || reachoutHoldUntil(lock, Date.now()) !== null) {
      throw new Error('WAHA recovery held: human action or enforcement expiry required');
    }
  }
}

/** Request a pairing code for a session (phone-number login instead of QR). */
export async function wahaRequestPairing(session: string, phoneNumber: string): Promise<{ code?: string } | null> {
  try {
    await assertRecoveryAllowed(session);
    const res = await wahaPost(`/api/${encodeURIComponent(session)}/auth/request-code`, { phoneNumber }, 20000);
    if (!res.ok) return null;
    return (await res.json()) as { code?: string };
  } catch {
    return null;
  }
}

/** History sync (Phase-6): the customer chat ids of a session (@c.us / @lid only — no group/status/
 *  newsletter). Returns [] on any error so the caller can report a failed endpoint. */
export async function wahaListChats(session: string, limit = 300): Promise<string[]> {
  try {
    const res = await wahaFetch(`/api/${encodeURIComponent(session)}/chats/overview?limit=${limit}`, 20000);
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return (data as Array<{ id?: unknown }>)
      .map((c) => {
        const id = c.id as { _serialized?: string } | string | undefined;
        return typeof id === 'string' ? id : id?._serialized || '';
      })
      .filter((id) => !!id && (id.endsWith('@c.us') || id.endsWith('@lid')));
  } catch {
    return [];
  }
}

/** Keep the timeout alive through JSON consumption, including a stalled response body. */
async function wahaInventoryPage(path: string): Promise<{ status: number; data: unknown }> {
  const response = await wahaFetch(path, 15000);
  if (response.status === 404) return { status: 404, data: null };
  if (!response.ok) throw new Error(`WAHA HTTP ${response.status}`);
  return { status: response.status, data: await response.json() };
}

/** A single unfiltered source page: pagination includes groups even though inventory excludes them. */
export async function wahaChatOverviewPage(session: string, offset: number): Promise<{ ids: unknown[]; hasMore: boolean }> {
  const { status, data } = await wahaInventoryPage(`/api/${encodeURIComponent(session)}/chats/overview?limit=100&offset=${offset}`);
  if (status === 404) throw new Error('WAHA HTTP 404');
  if (!Array.isArray(data)) throw new Error('WAHA invalid chat page');
  return { ids: data.map(row => row?.id), hasMore: data.length >= 100 };
}

export async function wahaLidsPage(session: string, offset: number): Promise<{
  pairs: { lid?: unknown; pn?: unknown }[]; hasMore: boolean; unavailable?: boolean;
}> {
  const { status, data } = await wahaInventoryPage(`/api/${encodeURIComponent(session)}/lids?limit=100&offset=${offset}`);
  if (status === 404) return { pairs: [], hasMore: false, unavailable: true };
  if (!Array.isArray(data) || data.some(row => !row || typeof row !== 'object')) throw new Error('WAHA invalid lids page');
  return { pairs: data, hasMore: data.length >= 100 };
}

/**
 * قايمة محادثات الجلسة **كاملة** مع بياناتها — بترقيم صفحات حقيقي.
 *
 * `wahaListChats` فوق مثبّتة على `limit=300` ومن غير `offset`، فبترجّع أحدث 300
 * بس وبترمي كل حاجة تانية. القياس الفعلي يوم 6 سبتمبر طلّع **629 محادثة على رقم
 * 38 لوحده** (والداش بورد شايف 63)، يعني السقف ده كان بيخفي أغلب الجمهور.
 *
 * الاستخدام: بناء جمهور الحملات. **قراءة بس** — مفيش أي إرسال، فمفيش خطر حظر.
 * بيرجّع الأفراد بس (`@c.us` / `@lid`)؛ الجروبات والقنوات وقوايم البث بتتشال.
 */
export async function wahaListChatOverviews(
  session: string,
  opts: { pageSize?: number; maxPages?: number; timeoutMs?: number } = {},
): Promise<{ rows: WahaChatOverviewRow[]; truncated: boolean; error: string | null }> {
  const pageSize = Math.min(200, Math.max(20, opts.pageSize ?? 100));
  const maxPages = Math.max(1, opts.maxPages ?? 30);
  const timeoutMs = opts.timeoutMs ?? 25000;
  const rows: WahaChatOverviewRow[] = [];
  const seen = new Set<string>();

  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    let res: Response;
    try {
      res = await wahaFetch(
        `/api/${encodeURIComponent(session)}/chats/overview?limit=${pageSize}&offset=${offset}`,
        timeoutMs,
      );
    } catch (e) {
      // صفحة وقعت في النص: نرجّع اللي جمعناه ومعاه العلامة إنه ناقص — **مش** نرجّع
      // قايمة ناقصة كأنها كاملة، عشان محدش يبني حملة على جمهور مبتور من غير ما يعرف.
      return { rows, truncated: true, error: e instanceof Error ? e.message : 'fetch failed' };
    }
    if (!res.ok) {
      return { rows, truncated: page > 0, error: `HTTP ${res.status}` };
    }
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return { rows, truncated: true, error: 'bad json' };
    }
    if (!Array.isArray(data) || data.length === 0) {
      return { rows, truncated: false, error: null };
    }

    for (const raw of data as Array<Record<string, unknown>>) {
      const row = normalizeChatOverviewRow(raw);
      if (!row) continue;
      if (seen.has(row.chatId)) continue;
      seen.add(row.chatId);
      rows.push(row);
    }

    // صفحة ناقصة = آخر صفحة. WAHA بيرجّع أقل من `limit` عند النهاية.
    if (data.length < pageSize) return { rows, truncated: false, error: null };
  }
  // خلصنا الصفحات المسموحة والداتا لسه ماخلصتش
  return { rows, truncated: true, error: null };
}

/** بيطبّع صف `/chats/overview` — بيرجّع `null` لأي حاجة مش محادثة فرد. */
function normalizeChatOverviewRow(raw: Record<string, unknown>): WahaChatOverviewRow | null {
  const idField = raw.id as { _serialized?: string } | string | undefined;
  const chatId = typeof idField === 'string' ? idField : idField?._serialized || '';
  if (!chatId) return null;
  // أفراد بس: الجروبات (@g.us) والقنوات (@newsletter) وقوايم البث (@broadcast) بره
  if (!chatId.endsWith('@c.us') && !chatId.endsWith('@lid')) return null;

  const chat = (raw._chat as Record<string, unknown> | undefined) || {};
  if (chat.isGroup === true) return null;

  const last = (raw.lastMessage as Record<string, unknown> | undefined) || null;
  const tsRaw = last?.timestamp ?? chat.timestamp;
  const lastMessageTs = typeof tsRaw === 'number' && Number.isFinite(tsRaw) ? tsRaw : null;
  const nameRaw = raw.name ?? chat.name;
  const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : null;

  return {
    chatId,
    name,
    lastMessageTs,
    lastMessageFromMe: last && typeof last.fromMe === 'boolean' ? (last.fromMe as boolean) : null,
    isGroup: false,
    archived: chat.archived === true,
    unreadCount: typeof chat.unreadCount === 'number' ? (chat.unreadCount as number) : 0,
  };
}

/** History sync: the most-recent `limit` messages of a chat (payload shape == the webhook's). */
export async function wahaFetchChatMessages(session: string, chatId: string, limit = 50, timeoutMs = 15000): Promise<Record<string, unknown>[]> {
  try {
    const res = await wahaFetch(
      `/api/${encodeURIComponent(session)}/chats/${encodeURIComponent(chatId)}/messages?limit=${limit}&downloadMedia=false`,
      timeoutMs,
    );
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

/**
 * Resolve a WhatsApp `@lid` to a normalized digits-only phone. Reads a PERSISTENT cache
 * (gateway_lid_map/{lid}) first so we hit WAHA's `/lids/{lid}` at most once per lid — Vercel's
 * in-memory cache is cold nearly every invocation. Returns null if unresolvable (caller must
 * quarantine + alert, never key a conversation on a lid). Phase-0 review H1.
 */
export async function resolveLidToPhone(session: string, lid: string): Promise<string | null> {
  if (!isLidJid(lid)) return normalizePhoneForConversationId(lid);
  const db = getAdminDb();
  const ref = db.collection('gateway_lid_map').doc(lid);
  try {
    const cached = await ref.get();
    if (cached.exists) {
      const phone = (cached.data() as { phone?: string } | undefined)?.phone;
      if (phone) return phone;
    }
  } catch {
    /* cache read is best-effort */
  }
  // Distinguish PERMANENT (404 = unknown lid → null → quarantine) from TRANSIENT (timeout /
  // network / 5xx → THROW → webhook returns 500 → WAHA retries). Mapping transient to null would
  // quarantine + 200 the message and lose it forever (Phase-1 review H2).
  const res = await wahaFetch(`/api/${encodeURIComponent(session)}/lids/${encodeURIComponent(lid)}`, 6000);
  if (res.status === 404) return null; // permanent: lid genuinely not mapped
  if (!res.ok) throw new Error(`lids resolve failed: HTTP ${res.status}`); // transient → retry
  const data = (await res.json()) as { lid?: string; pn?: string };
  const phone = normalizePhoneForConversationId(data?.pn);
  if (!phone) return null; // resolved but pn missing/bad → quarantine (permanent for this payload)
  try {
    await ref.set({ id: lid, lid, pn: data.pn ?? null, phone, session, cachedAt: Timestamp.now() }, { merge: true });
  } catch {
    /* cache write is best-effort */
  }
  return phone;
}

/**
 * Fetch bounded bytes through WAHA's authenticated files API. The payload URL/file name is
 * used only to choose the extension; it is never fetched. Both storage paths share this helper.
 */
export async function fetchWahaMediaBytes(
  session: string,
  messageId: string,
  mediaUrlOrFileName: string | null | undefined,
  mimetype: string | null | undefined,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const ext = extFromUrlOrMime(mediaUrlOrFileName, mimetype);
  try {
    // Authenticated WAHA files API ONLY (no fetch of the payload media.url — it defaults to an
    // unreachable localhost and fetching a payload-supplied URL is an SSRF vector). messageId encoded.
    const res = await wahaFetch(`/api/files/${encodeURIComponent(session)}/${encodeURIComponent(messageId)}.${ext}`, 25000);
    if (res.ok) {
      const len = Number(res.headers.get('content-length') || '0');
      if (len && len > maxBytes) {
        await res.body?.cancel();
        console.warn('[waha] media too large — skipping');
        return null;
      }
      if (!res.body) return null;
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > maxBytes) { await reader.cancel(); return null; }
          chunks.push(next.value);
        }
      } finally { reader.releaseLock(); }
      return Buffer.concat(chunks, size);
    }
  } catch (e) {
    console.error('[waha] media fetch failed');
  }
  return null;
}

/** Legacy public gateway upload, retaining its 30 MiB cap and public URL result. */
export async function downloadWahaMediaToR2(
  session: string,
  messageId: string,
  mediaUrl?: string | null,
  mimetype?: string | null,
): Promise<string | null> {
  const db = getAdminDb();
  const messageRef = db.collection('gateway_messages').doc(gatewayDedupKey(session, messageId));
  if (await gatewayMessageIsPrivate(db, (await messageRef.get()).data())) return null;
  const ext = extFromUrlOrMime(mediaUrl, mimetype);
  const bytes = await fetchWahaMediaBytes(session, messageId, mediaUrl, mimetype, 30 * 1024 * 1024);
  if (!bytes) return null;
  const buf = Buffer.from(bytes);
  if (await gatewayMessageIsPrivate(db, (await messageRef.get()).data())) return null;
  try {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');
    const filePath = `gateway-media/${Date.now()}-${sanitizeId(messageId)}.${ext}`;
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: filePath,
        Body: buf,
        ContentType: (mimetype || 'application/octet-stream').split(';')[0].trim(),
        CacheControl: 'public, max-age=31536000',
      }),
    );
    return `${R2_PUBLIC_URL}/${filePath}`;
  } catch (e) {
    console.error('[waha] media R2 upload failed');
    return null;
  }
}

async function wahaPost(path: string, body: unknown, timeoutMs = 15000): Promise<Response> {
  return wahaRequest(path, { method: 'POST',
    headers: { 'X-Api-Key': WAHA_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, timeoutMs);
}

/** Generic WAHA session-management call (used by the admin routes: create/qr/pairing/logout/delete). */
export async function wahaSessionApi(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs = 15000): Promise<{ ok: boolean; status: number; data: unknown }> {
  const recoverySession = path.match(/^\/api\/sessions\/([^/?]+)\/(?:restart|logout|start|stop)(?:\?|$)/)?.[1];
  if (method !== 'GET' && (recoverySession || path === '/api/server/stop')) {
    try { await assertRecoveryAllowed(recoverySession ? decodeURIComponent(recoverySession) : undefined); }
    catch { return { ok: false, status: 409, data: { error: 'recovery_held' } }; }
  }
  const res = await wahaRequest(path, {
    method,
    headers: { 'X-Api-Key': WAHA_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }, timeoutMs);
  let data: unknown = null;
  try { data = await res.json(); } catch { data = null; }
  const session = path.match(/^\/api\/sessions\/([^/?]+)(?:\/me)?(?:\?|$)/)?.[1]
    ?? path.match(/^\/api\/([^/?]+)\/me(?:\?|$)/)?.[1];
  const reachoutTimelock = normalizeReachoutTimelock(data);
  if (res.ok && session && reachoutTimelock) {
    await persistReachoutTimelock(getAdminDb(), decodeURIComponent(session), reachoutTimelock, Date.now());
  }
  // WAHA also embeds /me in its session inventory response.
  if (res.ok && method === 'GET' && /^\/api\/sessions(?:\?|$)/.test(path) && Array.isArray(data)) {
    for (const row of data.slice(0, 100)) {
      const lock = normalizeReachoutTimelock(row);
      if (lock && typeof row?.name === 'string' && row.name && !row.name.includes('/')) {
        await persistReachoutTimelock(getAdminDb(), row.name, lock, Date.now());
      }
    }
  }
  return { ok: res.ok, status: res.status, data };
}

/** Rejections also halt the shared sales/AI/campaign/follow-up number health. */
async function enforcedSendError(session: string, endpoint: string, status: number, detail: string): Promise<Error> {
  const error = wahaSendError(endpoint, status, detail);
  if ('providerCode' in error && (error.providerCode === 463 || error.providerCode === 475)) {
    try { await persistSendEnforcement(getAdminDb(), session, error, Date.now()); }
    catch { console.error('[waha] enforcement persistence deferred'); }
  }
  return error;
}

/**
 * Human-paced text send (anti-ban §8.2): sendSeen → startTyping → short jittered delay →
 * sendText → stopTyping. Returns WAHA's message id (or null). Modest delay so the moderator's
 * click still feels responsive and the route stays well under the serverless timeout.
 */
export async function sendWahaText(session: string, phone: string, text: string): Promise<string | null> {
  return sendWahaTextImpl(session, phone, text);
}

export interface WahaTextOptions {
  replyTo?: string;
}

export function sendWahaTextGuarded(session: string, address: string, text: string,
  beforeSend: () => Promise<boolean>, enforcementScope: 'shared' | 'sanad' = 'shared',
  options?: WahaTextOptions): Promise<string | null | { aborted: true }> {
  return sendWahaTextImpl(session, address, text, beforeSend, enforcementScope, options);
}

async function sendWahaTextImpl(session: string, phone: string, text: string): Promise<string | null>;
async function sendWahaTextImpl(session: string, phone: string, text: string,
  beforeSend: () => Promise<boolean>, enforcementScope?: 'shared' | 'sanad',
  options?: WahaTextOptions): Promise<string | null | { aborted: true }>;
async function sendWahaTextImpl(session: string, phone: string, text: string,
  beforeSend?: () => Promise<boolean>, enforcementScope: 'shared' | 'sanad' = 'shared',
  options?: WahaTextOptions): Promise<string | null | { aborted: true }> {
  const chatId = toWahaChatId(phone);
  // Non-fatal presence hints — short timeouts so worst-case total stays under the route's maxDuration.
  // Fired CONCURRENTLY: they are independent signals, and awaiting them in series paid two full
  // round-trips (and up to 2× the timeout when WAHA is wedged) on every single send while the
  // serverless instance sat billable doing nothing. A human marks seen and starts typing at
  // essentially the same moment anyway, so this does not weaken the anti-ban pacing.
  await Promise.all([
    wahaPost('/api/sendSeen', { session, chatId }, 2000).then(res => res.body?.cancel()).catch(() => { /* non-fatal */ }),
    wahaPost('/api/startTyping', { session, chatId }, 2000).then(res => res.body?.cancel()).catch(() => { /* non-fatal */ }),
  ]);
  // Typing dwell (anti-ban §8.2). This is a DELIBERATE human-pacing delay, not dead weight — it is
  // the main thing that keeps the instance alive per send, but shortening it toward 0 is what gets
  // unofficial numbers banned. Trimmed to a 1.8s cap (was 2.5s): still a clearly human pause.
  await sleep(Math.min(1800, Math.max(600, text.length * 25)));
  let messageId: string | null = null;
  try {
    if (beforeSend && !await beforeSend()) return { aborted: true };
    const res = await wahaPost('/api/sendText', {
      session, chatId, text, ...(options?.replyTo ? { reply_to: options.replyTo } : {}),
    }, 15000);
    // Only a non-ok HTTP status is a real failure. If res.ok, the message WAS delivered — an odd/
    // non-JSON body must NOT throw (that would 502 → client retry → double-send). Phase-2 review M5.
    // Carry WAHA's own reason forward. A bare status hid the one error that actually matters here —
    // 422 "Session ... does not exist" after a number is re-linked — behind a generic "send failed".
    if (!res.ok) {
      let detail = '';
      try { detail = await res.text(); } catch { /* body unreadable */ }
      throw enforcementScope === 'sanad' ? wahaSendError('sendText', res.status, detail)
        : await enforcedSendError(session, 'sendText', res.status, detail);
    }
    try {
      const data = (await res.json()) as { id?: { _serialized?: string } | string };
      messageId = typeof data.id === 'string' ? data.id : data.id?._serialized ?? null;
    } catch {
      messageId = null;
    }
  } finally {
    try { await (await wahaPost('/api/stopTyping', { session, chatId }, 3000)).body?.cancel(); } catch { /* non-fatal */ }
  }
  return messageId;
}

/**
 * Send an outbound media message (image/video/audio/document) by URL. WAHA fetches the file from
 * the (public R2) url and delivers it. Mirrors sendWahaText's parse-after-ok discipline: only a
 * non-ok HTTP status is a real failure — an odd body must not throw (would 502 → retry → double-send).
 */
export async function sendWahaMedia(
  session: string,
  phone: string,
  mediaType: 'image' | 'video' | 'audio' | 'document',
  url: string,
  filename: string,
  mimetype: string,
  caption?: string,
  privateOptions?: { data?: string; beforeSend?: () => Promise<void> },
): Promise<string | null> {
  const chatId = toWahaChatId(phone);
  const endpoint =
    mediaType === 'image' ? '/api/sendImage'
      : mediaType === 'video' ? '/api/sendVideo'
        : mediaType === 'audio' ? '/api/sendVoice'
          : '/api/sendFile';
  const payload: Record<string, unknown> = { session, chatId, file: { ...(privateOptions?.data ? { data: privateOptions.data } : { url }), filename, mimetype } };
  if (caption && mediaType !== 'audio') payload.caption = caption; // sendVoice has no caption
  try { await (await wahaPost('/api/sendSeen', { session, chatId }, 3000)).body?.cancel(); } catch { /* non-fatal */ }
  await privateOptions?.beforeSend?.();
  const res = await wahaPost(endpoint, payload, 25000);
  // WAHA's reason MUST ride on the error, same as sendWahaText: the route's session-heal checks
  // ("status is not as expected" / "does not exist") read the message text, so a bare status made
  // them dead code on the media path — and a WEBJS engine break (Sep-2026, 2026.8.2: every
  // sendFile/sendImage → 500) read as a bare "send failed" for five days.
  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch { /* body unreadable */ }
    throw await enforcedSendError(session, endpoint, res.status, detail);
  }
  let messageId: string | null = null;
  try {
    const data = (await res.json()) as { id?: { _serialized?: string } | string };
    messageId = typeof data.id === 'string' ? data.id : data.id?._serialized ?? null;
  } catch {
    messageId = null;
  }
  return messageId;
}

/** Sanad private document send: bytes only, with its final guard immediately before POST. */
export async function sendWahaFileGuarded(session: string, address: string,
  file: { data: string; filename: string; mimetype: string; caption: string },
  beforeSend: () => Promise<boolean>): Promise<string | null | { aborted: true }> {
  const chatId = toWahaChatId(address);
  if (!await beforeSend()) return { aborted: true };
  const res = await wahaPost('/api/sendFile', { session, chatId,
    file: { data: file.data, filename: file.filename, mimetype: file.mimetype }, caption: file.caption }, 25000);
  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch { /* unreadable body */ }
    throw wahaSendError('/api/sendFile', res.status, detail);
  }
  try {
    const data = (await res.json()) as { id?: { _serialized?: string } | string };
    return typeof data.id === 'string' ? data.id : data.id?._serialized ?? null;
  } catch { return null; }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

const KNOWN_EXTS = new Set([
  'jpeg', 'jpg', 'png', 'webp', 'gif', 'oga', 'ogg', 'opus', 'mp3', 'm4a', 'aac',
  'mp4', '3gp', 'webm', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt',
]);
function extFromUrlOrMime(url?: string | null, mime?: string | null): string {
  // Prefer the URL extension ONLY if it's a real known extension (avoids 'us' from '@c.us', etc.).
  const fromUrl = url?.split('?')[0].split('.').pop()?.toLowerCase();
  if (fromUrl && KNOWN_EXTS.has(fromUrl)) return fromUrl;
  const m = (mime || '').split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'audio/ogg': 'oga', 'audio/opus': 'opus', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac',
    'audio/webm': 'webm', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/webm': 'webm',
    'application/pdf': 'pdf',
    // office/document mimes — WAHA stores these under their real extension; without these the
    // media-retry cron (which has no media.url to sniff) would fall to 'bin' and 404 (Phase-4 trace).
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'text/plain': 'txt',
  };
  return map[m] || 'bin';
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 90);
}
