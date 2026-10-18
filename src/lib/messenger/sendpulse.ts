// SendPulse bridge for Facebook Messenger — sends/receives through SendPulse's
// already-approved Meta app, bypassing our own app's pending pages_messaging
// review. Spec verified 2026-06-13 against the official OpenAPI
// (api.sendpulse.com/.well-known/openapi/facebook.yaml) + sendpulse.com docs.
//
// Identity bridging: our inbox is keyed by Messenger PSID, but SendPulse
// addresses contacts ONLY by its own contact_id (no lookup-by-PSID endpoint).
// The webhook contact object does NOT carry the PSID either — it must be
// fetched once per contact via GET /contacts/get and cached in Firestore
// (`sendpulse_contacts/{contactId}` + `sendpulseContactId` on the conversation).

import crypto from 'crypto';
import { getDb, Timestamp, FieldValue } from '../whatsapp/db';
import { getSpSettings } from './sendpulse-settings';

const SP_BASE = 'https://api.sendpulse.com';
const FB_BASE = `${SP_BASE}/messenger`; // Facebook bots ONLY (not /live-chat or /chatbots)

// Credentials come from sendpulse-settings.ts (dashboard-saved key, else env): either a static
// API key (Settings → API → API keys, sent as the Bearer token as-is) or the OAuth client
// id/secret pair (Settings → API → Client credentials).
const getPageId = () => (process.env.MESSENGER_PAGE_ID || '').trim();

export async function isSendpulseConfigured(): Promise<boolean> {
  const s = await getSpSettings();
  return !!(s.apiKey || (s.clientId && s.clientSecret));
}

// ====== OAuth token (valid 1h; SendPulse asks to reuse until expiry) ======
let cachedToken: { token: string; expiresAt: number; clientId: string } | null = null;

async function getToken(): Promise<string> {
  const s = await getSpSettings();
  if (s.apiKey) return s.apiKey;
  if (cachedToken && cachedToken.clientId === s.clientId && Date.now() < cachedToken.expiresAt) return cachedToken.token;
  const res = await fetch(`${SP_BASE}/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: s.clientId,
      client_secret: s.clientSecret,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`SendPulse auth failed (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
  }
  // Cache for 50 min (expires_in is 3600s) — module-level survives warm invocations.
  cachedToken = { token: data.access_token, expiresAt: Date.now() + 50 * 60 * 1000, clientId: s.clientId };
  return data.access_token;
}

/** Forget everything tied to the old account — called when the dashboard switches SendPulse accounts. */
export async function resetSpAccountCaches(): Promise<void> {
  cachedToken = null;
  noBotUntil.clear();
  replyFlowIds.clear();
  directPaidOnlyUntil = 0;
  await getDb().collection('messenger_meta').doc('sendpulse').set(
    { botIds: FieldValue.delete(), botId: FieldValue.delete(), botName: FieldValue.delete(), updatedAt: Timestamp.now() },
    { merge: true }
  );
}

// `token` lets the settings route test a candidate key before saving it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function spFetch(path: string, init?: { method?: string; body?: Record<string, any> }, token?: string): Promise<any> {
  token = token || (await getToken());
  const res = await fetch(`${FB_BASE}${path}`, {
    method: init?.method || 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any = null;
  try { data = await res.json(); } catch { /* non-JSON error body */ }
  if (!res.ok || data?.success === false) {
    throw new Error(`SendPulse API ${path} failed (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 300)}`);
  }
  return data;
}

// ====== Bot resolution (one bot per Facebook Page, cached in Firestore) ======
// `messenger_meta/sendpulse` keeps `botIds.{pageId}`; the original single `botId` field is
// the primary page's. A page with no SendPulse bot is remembered in memory for a while so
// every send to it doesn't re-list the bots.
const NO_BOT_TTL_MS = 10 * 60 * 1000;
const noBotUntil = new Map<string, number>();

export async function resolveBotId(pageId: string = getPageId()): Promise<string | null> {
  const isPrimary = pageId === getPageId();
  const envBot = (await getSpSettings()).envBotId;
  if (envBot && isPrimary) return envBot;
  if ((noBotUntil.get(pageId) || 0) > Date.now()) return null;

  const db = getDb();
  const metaRef = db.collection('messenger_meta').doc('sendpulse');
  const cached = (await metaRef.get()).data();
  const cachedId = cached?.botIds?.[pageId] || (isPrimary ? cached?.botId : null);
  if (cachedId) return cachedId as string;

  const res = await spFetch('/bots');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bot = (res.data || []).find((b: any) => String(b.channel_data?.id) === pageId);
  if (!bot) {
    noBotUntil.set(pageId, Date.now() + NO_BOT_TTL_MS);
    return null;
  }
  await metaRef.set(
    {
      botIds: { [pageId]: bot.id },
      ...(isPrimary ? { botId: bot.id, botName: bot.channel_data?.name || '' } : {}),
      updatedAt: Timestamp.now(),
    },
    { merge: true }
  );
  return bot.id as string;
}

// ====== Contact ↔ PSID bridging ======
export interface SpContactInfo {
  psid: string;
  name?: string;
  profilePic?: string;
  botId?: string;
}

// Fetch contact details from SendPulse (channel_data.id IS the Messenger PSID).
export async function getSpContact(contactId: string): Promise<SpContactInfo | null> {
  try {
    const res = await spFetch(`/contacts/get?id=${encodeURIComponent(contactId)}`);
    const ch = res.data?.channel_data;
    if (!ch?.id) return null;
    return {
      psid: String(ch.id),
      name: ch.name || undefined,
      profilePic: ch.profile_pic || undefined,
      ...(res.data?.bot_id ? { botId: String(res.data.bot_id) } : {}),
    };
  } catch {
    return null;
  }
}

/** Drop a contact id that no longer exists in SendPulse (deleted by cleanup, by hand, or an
 *  account switch) so the next send re-resolves the customer's current contact. */
export async function forgetSpContact(contactId: string, psid?: string): Promise<void> {
  const db = getDb();
  await db.collection('sendpulse_contacts').doc(contactId).delete().catch(() => {});
  if (!psid) return;
  const convRef = db.collection('messenger_conversations').doc(psid);
  const conv = await convRef.get();
  if (conv.exists && conv.data()?.sendpulseContactId === contactId) {
    await convRef.update({ sendpulseContactId: FieldValue.delete(), sendpulseBotId: FieldValue.delete() });
  }
}

// Map a SendPulse contact id → PSID, caching in Firestore both directions.
export async function mapContactToPsid(contactId: string): Promise<SpContactInfo | null> {
  const db = getDb();
  const mapRef = db.collection('sendpulse_contacts').doc(contactId);
  const cached = await mapRef.get();
  if (cached.exists && cached.data()?.psid) {
    const d = cached.data()!;
    return { psid: d.psid as string, name: (d.name as string) || undefined, profilePic: (d.profilePic as string) || undefined };
  }
  const info = await getSpContact(contactId);
  if (!info) return null;
  await mapRef.set({ ...info, createdAt: Timestamp.now() }, { merge: true });
  // Stamp the PSID-keyed conversation with the send address.
  await db.collection('messenger_conversations').doc(info.psid).set(
    { sendpulseContactId: contactId, ...(info.botId ? { sendpulseBotId: info.botId } : {}) },
    { merge: true }
  );
  return info;
}

// A cached contact id is only trusted for the bot it was found on — after an account switch
// the page has a new bot, so old ids are skipped (legacy entries without a bot are trusted;
// a stale one is caught by the send-side retry in withLiveContact).
const sameBot = (stored: unknown, botId: string) => !stored || stored === botId;

// Find the SendPulse contact id for a PSID on `pageId`'s bot. Order: conversation doc →
// mapping collection → paged /chats scan (bounded; respects the 10 req/s cap). A PSID is
// scoped to one page, so a cached mapping can't belong to another page's bot. Pages
// without a SendPulse bot resolve to null before any Firestore read.
export async function resolveSpContactId(psid: string, pageId?: string): Promise<string | null> {
  const botId = await resolveBotId(pageId);
  if (!botId) return null;

  const db = getDb();
  const conv = await db.collection('messenger_conversations').doc(psid).get();
  const cd = conv.data();
  if (cd?.sendpulseContactId && sameBot(cd.sendpulseBotId, botId)) return cd.sendpulseContactId as string;

  const mapped = await db.collection('sendpulse_contacts').where('psid', '==', psid).limit(5).get();
  const hitDoc = mapped.docs.find((d) => sameBot(d.data().botId, botId));
  if (hitDoc) {
    const contactId = hitDoc.id;
    await db.collection('messenger_conversations').doc(psid).set({ sendpulseContactId: contactId, sendpulseBotId: botId }, { merge: true });
    return contactId;
  }

  for (let skip = 0; skip < 500; skip += 50) {
    const res = await spFetch(`/chats?bot_id=${encodeURIComponent(botId)}&size=50&skip=${skip}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chats: any[] = res.data || [];
    if (!chats.length) break;
    const hit = chats.find((c) => String(c.contact?.channel_data?.id) === psid);
    if (hit?.contact?.id) {
      const contactId = String(hit.contact.id);
      await db.collection('sendpulse_contacts').doc(contactId).set(
        { psid, botId, name: hit.contact.channel_data?.name || '', createdAt: Timestamp.now() },
        { merge: true }
      );
      await db.collection('messenger_conversations').doc(psid).set({ sendpulseContactId: contactId, sendpulseBotId: botId }, { merge: true });
      return contactId;
    }
    if (chats.length < 50) break;
  }
  return null;
}

// ====== Sending ======
// Who a send goes to: the SendPulse contact, the PSID it maps to (echo markers), the page
// whose bot owns the contact, and whether Meta's 24h window is still open (from the
// conversation doc the poll keeps — unknown counts as open).
export interface SpTarget {
  contactId: string;
  psid: string;
  pageId: string;
  windowOpen: boolean;
}

export async function resolveSpTarget(
  psid: string,
  pageId: string,
  conv: { serviceWindowExpiresAt?: { toMillis?: () => number } | null } | undefined
): Promise<SpTarget | null> {
  const contactId = await resolveSpContactId(psid, pageId);
  if (!contactId) return null;
  const expiresMs = conv?.serviceWindowExpiresAt?.toMillis?.() || 0;
  return { contactId, psid, pageId, windowOpen: !expiresMs || expiresMs > Date.now() };
}

// Free SendPulse plans refuse /contacts/send AND /contacts/setVariable ("Available only on
// a paid tariff", error_code 3005 — both proven 2026-10-13) but still let the API run a
// flow for a contact. flows/run takes `external_data`, which the flow's Message element
// reads as a JSON path (SendPulse OpenAPI facebook.yaml: {{$['tracking_number']}}). So on a
// free plan the reply rides external_data into the bot's «dash reply» flow — one Message
// block containing {{$['dash_reply']}}, made once by hand in SendPulse (Bot structure →
// Flows). Media can't ride text, so on that path an image/file goes out as its link.
const PAID_ONLY_RE = /paid tariff|"error_code":3005/;
const REPLY_KEY = 'dash_reply';
const REPLY_FLOW_NAMES = ['dash reply', 'dash_reply'];
const FLOW_CHUNK = 600;
const FLOW_SETTLE_MS = 1000; // flows run asynchronously — keep the pieces of one reply in order
// After a refusal, flows carry the replies for a while, then direct is tried again — so a
// plan upgrade (or a trial) takes effect without a restart.
const DIRECT_RETRY_MS = 10 * 60 * 1000;
let directPaidOnlyUntil = 0;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// RESPONSE works inside Meta's 24h window; on failure retry once as
// MESSAGE_TAG + HUMAN_AGENT (human replies allowed up to 7 days).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function sendSpMessage(contactId: string, message: Record<string, any>): Promise<void> {
  try {
    await spFetch('/contacts/send', {
      method: 'POST',
      body: { contact_id: contactId, message: { type: 'RESPONSE', ...message } },
    });
  } catch (e) {
    if (PAID_ONLY_RE.test(errText(e))) throw e;
    console.warn('[sendpulse] RESPONSE send failed, retrying as HUMAN_AGENT:', errText(e));
    try {
      await spFetch('/contacts/send', {
        method: 'POST',
        body: { contact_id: contactId, message: { type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', ...message } },
      });
    } catch (e2) {
      // A refused retry must not hide why the first attempt failed.
      if (PAID_ONLY_RE.test(errText(e2))) throw e;
      throw e2;
    }
  }
}

const replyFlowIds = new Map<string, { id: string | null; at: number }>();

async function resolveReplyFlowId(botId: string): Promise<string | null> {
  const pinnedFlow = (await getSpSettings()).replyFlowId;
  if (pinnedFlow) return pinnedFlow;
  const cached = replyFlowIds.get(botId);
  if (cached && (cached.id || Date.now() - cached.at < 2 * 60 * 1000)) return cached.id;
  const res = await spFetch(`/flows?bot_id=${encodeURIComponent(botId)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const flow = (res.data || []).find((f: any) => REPLY_FLOW_NAMES.includes(String(f.name || '').trim().toLowerCase()));
  const id = flow?.id ? String(flow.id) : null;
  replyFlowIds.set(botId, { id, at: Date.now() });
  return id;
}

/** Split on line/word boundaries so a long reply goes out as a few readable messages. */
function chunkText(text: string, size: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size / 2) cut = rest.lastIndexOf(' ', size);
    if (cut < size / 2) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// One flow send at a time per contact, spaced out — flows run asynchronously, so two
// quick replies (or the pieces of a long one) could otherwise arrive out of order.
const contactQueue = new Map<string, Promise<void>>();

function inContactQueue(contactId: string, job: () => Promise<void>): Promise<void> {
  const prev = contactQueue.get(contactId) || Promise.resolve();
  const run = prev.then(job);
  const tail = run.catch(() => {}).then(() => new Promise<void>((r) => setTimeout(r, FLOW_SETTLE_MS)));
  contactQueue.set(contactId, tail);
  tail.then(() => {
    if (contactQueue.get(contactId) === tail) contactQueue.delete(contactId);
  });
  return run;
}

async function sendViaReplyFlow(t: SpTarget, text: string): Promise<string[]> {
  // A flow send can't report a closed window (flows/run just says "true"), so check first.
  if (!t.windowOpen) throw new Error('SendPulse flow: customer is outside the 24h messaging window');
  const botId = await resolveBotId(t.pageId);
  const flowId = botId ? await resolveReplyFlowId(botId) : null;
  if (!flowId) throw new Error('SENDPULSE_REPLY_FLOW_MISSING');
  const chunks = chunkText(text, FLOW_CHUNK);
  await inContactQueue(t.contactId, async () => {
    for (let i = 0; i < chunks.length; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, FLOW_SETTLE_MS));
      await spFetch('/flows/run', {
        method: 'POST',
        body: { contact_id: t.contactId, flow_id: flowId, external_data: { [REPLY_KEY]: chunks[i] } },
      });
    }
  });
  return chunks;
}

/** Direct send when the plan allows it, else the reply flow. Returns the texts the page inbox will show. */
async function deliver(
  t: SpTarget,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  message: Record<string, any>,
  shownText: string,
  flowText: string
): Promise<string[]> {
  const tryDirect = async (): Promise<string[] | null> => {
    try {
      await sendSpMessage(t.contactId, message);
      directPaidOnlyUntil = 0;
      return [shownText];
    } catch (e) {
      if (!PAID_ONLY_RE.test(errText(e))) throw e;
      directPaidOnlyUntil = Date.now() + DIRECT_RETRY_MS;
      console.warn('[sendpulse] direct sends are paid-only on this plan — using the «dash reply» flow');
      return null;
    }
  };
  const triedDirect = Date.now() >= directPaidOnlyUntil;
  if (triedDirect) {
    const sent = await tryDirect();
    if (sent) return sent;
  }
  try {
    return await sendViaReplyFlow(t, flowText);
  } catch (e) {
    // No flow to fall back on and the refusal is only remembered — the plan may have been
    // upgraded since (a trial started right after a refused send): ask SendPulse again now.
    if (triedDirect || !/SENDPULSE_REPLY_FLOW_MISSING/.test(errText(e))) throw e;
    const sent = await tryDirect();
    if (sent) return sent;
    throw e;
  }
}

// Refusals that say nothing about the contact itself — no point re-resolving it.
const NOT_A_CONTACT_PROBLEM_RE = /paid tariff|"error_code":3005|outside the 24h|SENDPULSE_REPLY_FLOW_MISSING|auth failed|HTTP 401|HTTP 429/;

// The cleanup cron (sendpulse-cleanup.ts) deletes idle contacts, and a customer who writes
// again comes back as a NEW SendPulse contact. A send to the old id then fails — so when a
// send fails and the contact is gone, re-resolve the customer's current contact and retry once.
async function withLiveContact(t: SpTarget, send: (t: SpTarget) => Promise<string[]>): Promise<{ t: SpTarget; shown: string[] }> {
  try {
    return { t, shown: await send(t) };
  } catch (e) {
    if (NOT_A_CONTACT_PROBLEM_RE.test(errText(e)) || (await getSpContact(t.contactId))) throw e;
    await forgetSpContact(t.contactId, t.psid);
    const fresh = await resolveSpContactId(t.psid, t.pageId).catch(() => null);
    if (!fresh || fresh === t.contactId) throw e;
    const t2 = { ...t, contactId: fresh };
    return { t: t2, shown: await send(t2) };
  }
}

async function finish(r: { t: SpTarget; shown: string[] }): Promise<void> {
  pauseSpAutomation(r.t.contactId);
  for (const s of r.shown) await rememberSpEcho(r.t.psid, s);
}

export async function sendSpText(t: SpTarget, text: string): Promise<void> {
  await finish(await withLiveContact(t, (x) => deliver(x, { content_type: 'message', text }, text, text)));
}

// Attachments have no text in the page inbox — unless they went out as a link via the flow.
export async function sendSpImage(t: SpTarget, imageUrl: string): Promise<void> {
  await finish(await withLiveContact(t, (x) => deliver(x, { content_type: 'media_img', img: imageUrl }, '', imageUrl)));
}

export async function sendSpFile(t: SpTarget, fileUrl: string): Promise<void> {
  await finish(await withLiveContact(t, (x) => deliver(x, { content_type: 'media_file', file: fileUrl }, '', fileUrl)));
}

// ====== Echo suppression for the poll importer ======
// A SendPulse send doesn't hand back the Graph message id, yet the page inbox shows the
// message as sent by the page — so the poll (src/lib/messenger/poll-import.ts) would import
// it a second time next to the copy the send route already saved. Each send leaves a
// pending marker per (psid, text); the poll consumes one marker per matching outbound
// message and leaves a per-mid tombstone so later polls skip that mid too.
// Attachments sent directly have no text on either side, so they share the '' key.
const ECHO_WINDOW_MS = 30 * 60 * 1000;

function echoKey(psid: string, text: string): string {
  const norm = text.replace(/\s+/g, ' ').trim();
  return `${psid}_${crypto.createHash('sha1').update(norm).digest('hex').slice(0, 20)}`;
}

async function rememberSpEcho(psid: string, text: string): Promise<void> {
  try {
    await getDb().collection('messenger_sp_echo').doc(echoKey(psid, text)).set(
      { psid, pending: FieldValue.increment(1), at: Timestamp.now() },
      { merge: true }
    );
  } catch (e) {
    console.warn('[sendpulse] echo marker not saved (poll may show a duplicate):', e);
  }
}

/** True when this polled outbound message is the page-side copy of a SendPulse send we already saved. */
export async function isSpEcho(psid: string, mid: string, text: string, createdMs: number): Promise<boolean> {
  const col = getDb().collection('messenger_sp_echo');
  const tomb = col.doc(`mid_${mid}`);
  if ((await tomb.get()).exists) return true;

  const ref = col.doc(echoKey(psid, text));
  const snap = await ref.get();
  const d = snap.data();
  const atMs = d?.at?.toMillis?.() || 0;
  if (!d || !(d.pending > 0) || Math.abs(createdMs - atMs) > ECHO_WINDOW_MS) return false;
  await ref.set({ pending: FieldValue.increment(-1) }, { merge: true });
  await tomb.set({ psid, at: Timestamp.now() });
  return true;
}

// API sends are NOT documented to auto-pause SendPulse automations (only manual
// UI sends pause 60 min) — pause explicitly so the bot stays silent while a
// human is in the conversation. Fire-and-forget.
function pauseSpAutomation(contactId: string): void {
  spFetch('/contacts/setPauseAutomation', { method: 'POST', body: { contact_id: contactId, minutes: 60 } })
    .catch(() => { /* best-effort */ });
}

export async function sendSpTyping(contactId: string): Promise<void> {
  await spFetch('/contacts/sendTyping', { method: 'POST', body: { contact_id: contactId } });
}
