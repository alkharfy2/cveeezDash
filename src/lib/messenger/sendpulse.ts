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

import { getDb, Timestamp } from '../whatsapp/db';

const SP_BASE = 'https://api.sendpulse.com';
const FB_BASE = `${SP_BASE}/messenger`; // Facebook bots ONLY (not /live-chat or /chatbots)

const getClientId = () => (process.env.SENDPULSE_CLIENT_ID || '').trim();
const getClientSecret = () => (process.env.SENDPULSE_CLIENT_SECRET || '').trim();
const getPageId = () => (process.env.MESSENGER_PAGE_ID || '').trim();

export const isSendpulseConfigured = () => !!(getClientId() && getClientSecret());

// ====== OAuth token (valid 1h; SendPulse asks to reuse until expiry) ======
let cachedToken: { token: string; expiresAt: number } | null = null;

async function getToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token;
  const res = await fetch(`${SP_BASE}/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: getClientId(),
      client_secret: getClientSecret(),
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`SendPulse auth failed (HTTP ${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
  }
  // Cache for 50 min (expires_in is 3600s) — module-level survives warm invocations.
  cachedToken = { token: data.access_token, expiresAt: Date.now() + 50 * 60 * 1000 };
  return data.access_token;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function spFetch(path: string, init?: { method?: string; body?: Record<string, any> }): Promise<any> {
  const token = await getToken();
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

// ====== Bot resolution (one-time, cached in Firestore) ======
export async function resolveBotId(): Promise<string | null> {
  const envBot = (process.env.SENDPULSE_FB_BOT_ID || '').trim();
  if (envBot) return envBot;

  const db = getDb();
  const metaRef = db.collection('messenger_meta').doc('sendpulse');
  const cached = await metaRef.get();
  if (cached.exists && cached.data()?.botId) return cached.data()!.botId as string;

  const res = await spFetch('/bots');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const bot = (res.data || []).find((b: any) => String(b.channel_data?.id) === getPageId());
  if (!bot) return null;
  await metaRef.set({ botId: bot.id, botName: bot.channel_data?.name || '', updatedAt: Timestamp.now() }, { merge: true });
  return bot.id as string;
}

// ====== Contact ↔ PSID bridging ======
export interface SpContactInfo {
  psid: string;
  name?: string;
  profilePic?: string;
}

// Fetch contact details from SendPulse (channel_data.id IS the Messenger PSID).
export async function getSpContact(contactId: string): Promise<SpContactInfo | null> {
  try {
    const res = await spFetch(`/contacts/get?id=${encodeURIComponent(contactId)}`);
    const ch = res.data?.channel_data;
    if (!ch?.id) return null;
    return { psid: String(ch.id), name: ch.name || undefined, profilePic: ch.profile_pic || undefined };
  } catch {
    return null;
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
    { sendpulseContactId: contactId },
    { merge: true }
  );
  return info;
}

// Find the SendPulse contact id for a PSID. Order: conversation doc → mapping
// collection → paged /chats scan (bounded; respects the 10 req/s cap).
export async function resolveSpContactId(psid: string): Promise<string | null> {
  const db = getDb();
  const conv = await db.collection('messenger_conversations').doc(psid).get();
  if (conv.exists && conv.data()?.sendpulseContactId) return conv.data()!.sendpulseContactId as string;

  const mapped = await db.collection('sendpulse_contacts').where('psid', '==', psid).limit(1).get();
  if (!mapped.empty) {
    const contactId = mapped.docs[0].id;
    await db.collection('messenger_conversations').doc(psid).set({ sendpulseContactId: contactId }, { merge: true });
    return contactId;
  }

  const botId = await resolveBotId();
  if (!botId) return null;
  for (let skip = 0; skip < 500; skip += 50) {
    const res = await spFetch(`/chats?bot_id=${encodeURIComponent(botId)}&size=50&skip=${skip}`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chats: any[] = res.data || [];
    if (!chats.length) break;
    const hit = chats.find((c) => String(c.contact?.channel_data?.id) === psid);
    if (hit?.contact?.id) {
      const contactId = String(hit.contact.id);
      await db.collection('sendpulse_contacts').doc(contactId).set(
        { psid, name: hit.contact.channel_data?.name || '', createdAt: Timestamp.now() },
        { merge: true }
      );
      await db.collection('messenger_conversations').doc(psid).set({ sendpulseContactId: contactId }, { merge: true });
      return contactId;
    }
    if (chats.length < 50) break;
  }
  return null;
}

// ====== Sending ======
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
    console.warn('[sendpulse] RESPONSE send failed, retrying as HUMAN_AGENT:', e instanceof Error ? e.message : e);
    await spFetch('/contacts/send', {
      method: 'POST',
      body: { contact_id: contactId, message: { type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', ...message } },
    });
  }
}

export async function sendSpText(contactId: string, text: string): Promise<void> {
  await sendSpMessage(contactId, { content_type: 'message', text });
  pauseSpAutomation(contactId);
}

export async function sendSpImage(contactId: string, imageUrl: string): Promise<void> {
  await sendSpMessage(contactId, { content_type: 'media_img', img: imageUrl });
  pauseSpAutomation(contactId);
}

export async function sendSpFile(contactId: string, fileUrl: string): Promise<void> {
  await sendSpMessage(contactId, { content_type: 'media_file', file: fileUrl });
  pauseSpAutomation(contactId);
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
