// Keeps the SendPulse account under its subscriber cap. Every customer who messages the page
// becomes a SendPulse contact, and the plan caps contacts (Free and the cheapest Pro tier = 500),
// so ad traffic fills it in ~3 days. A contact whose last activity is old is useless to us:
// the dashboard already holds the whole conversation (poll/webhook copy), and Meta won't let us
// reply after the window anyway. So delete the stalest contacts down to `keepUnder`. A deleted
// customer who writes again is re-added by SendPulse as a new contact, and sendpulse.ts
// (withLiveContact / resolveSpContactId) picks the new id up on the next reply.
//
// Cost: 1 /account call per run; the contact list is only paged when over the target.
// Firestore: 1 read + ≤2 writes per deleted contact (forgetSpContact).

import { spFetch, forgetSpContact, isSendpulseConfigured } from './sendpulse';
import { getSpSettings, settingsRef } from './sendpulse-settings';
import { Timestamp } from '../whatsapp/db';

export interface SpAccountInfo {
  plan: string;
  maxContacts: number | null;
  contacts: number | null;
  exceeded: boolean;
  expired: boolean;
  expiredAt: string | null;
}

export async function getSpAccountInfo(token?: string): Promise<SpAccountInfo> {
  const res = await spFetch('/account', undefined, token);
  const d = res?.data || {};
  // The live API names it `tariff` (seen 2026-10-18); the OpenAPI spec says `plan`.
  const p = d.tariff || d.plan || {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  return {
    plan: String(p.code || ''),
    maxContacts: num(p.max_contacts),
    contacts: num(d.statistics?.contacts),
    exceeded: !!p.is_exceeded,
    expired: !!p.is_expired,
    expiredAt: p.expired_at ? String(p.expired_at) : null,
  };
}

export interface SpBotInfo { id: string; pageId: string; name: string }

export async function listSpBots(token?: string): Promise<SpBotInfo[]> {
  const res = await spFetch('/bots', undefined, token);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (res?.data || []).map((b: any) => ({
    id: String(b.id),
    pageId: String(b.channel_data?.id || ''),
    name: String(b.channel_data?.name || b.name || ''),
  }));
}

export interface SpCleanupResult {
  ran: boolean;
  reason?: string;
  contactsBefore?: number | null;
  target?: number;
  scanned?: number;
  eligible?: number;
  deleted: number;
  failed: number;
}

const PAGE_SIZE = 50;
const MAX_PAGES_PER_BOT = 60; // 3000 contacts — far above any plan we'd sit on
const MAX_DELETES_PER_RUN = 300;
const SPACING_MS = 150; // SendPulse allows ~10 req/s

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSendpulseCleanup(opts: { force?: boolean } = {}): Promise<SpCleanupResult> {
  const result = await doCleanup(opts);
  await settingsRef()
    .set({ lastCleanup: { ...result, at: Timestamp.now(), manual: !!opts.force } }, { merge: true })
    .catch(() => {});
  return result;
}

async function doCleanup({ force }: { force?: boolean }): Promise<SpCleanupResult> {
  if (!(await isSendpulseConfigured())) return { ran: false, reason: 'not_configured', deleted: 0, failed: 0 };
  const { cleanup } = await getSpSettings();
  if (!cleanup.enabled && !force) return { ran: false, reason: 'disabled', deleted: 0, failed: 0 };

  const account = await getSpAccountInfo();
  // Never aim above the plan's own cap (leave 10% headroom for the next burst of ad traffic).
  const target = account.maxContacts ? Math.min(cleanup.keepUnder, Math.floor(account.maxContacts * 0.9)) : cleanup.keepUnder;
  const before = account.contacts;
  if (before !== null && before <= target) {
    return { ran: true, reason: 'under_target', contactsBefore: before, target, deleted: 0, failed: 0 };
  }

  const idleCutoff = Date.now() - cleanup.minIdleHours * 3600 * 1000;
  const candidates: { id: string; psid: string; lastMs: number }[] = [];
  let scanned = 0;
  for (const bot of await listSpBots()) {
    for (let page = 0; page < MAX_PAGES_PER_BOT; page++) {
      const res = await spFetch(`/chats?bot_id=${encodeURIComponent(bot.id)}&size=${PAGE_SIZE}&skip=${page * PAGE_SIZE}`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chats: any[] = res?.data || [];
      for (const c of chats) {
        const contact = c?.contact;
        if (!contact?.id) continue;
        scanned++;
        const lastMs = Date.parse(contact.last_activity_at || contact.created_at || '');
        // Unknown activity time → keep (never delete what we can't prove is idle).
        if (!Number.isFinite(lastMs) || lastMs > idleCutoff) continue;
        candidates.push({ id: String(contact.id), psid: String(contact.channel_data?.id || ''), lastMs });
      }
      if (chats.length < PAGE_SIZE) break;
      await sleep(SPACING_MS);
    }
  }

  const total = before ?? scanned;
  const need = Math.max(0, total - target);
  candidates.sort((a, b) => a.lastMs - b.lastMs); // stalest first
  const victims = candidates.slice(0, Math.min(need, MAX_DELETES_PER_RUN));

  let deleted = 0;
  let failed = 0;
  for (const v of victims) {
    try {
      await spFetch('/contacts/delete', { method: 'POST', body: { contact_id: v.id } });
      deleted++;
      await forgetSpContact(v.id, v.psid || undefined).catch(() => {});
    } catch (e) {
      failed++;
      console.warn('[sendpulse-cleanup] delete failed', v.id, e instanceof Error ? e.message : e);
      // A plan-level refusal will refuse every contact — stop instead of hammering the API.
      if (failed >= 3 && deleted === 0) break;
    }
    await sleep(SPACING_MS);
  }

  return { ran: true, contactsBefore: before, target, scanned, eligible: candidates.length, deleted, failed };
}
