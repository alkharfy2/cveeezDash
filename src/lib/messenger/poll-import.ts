import { getBrandRegistry } from '../brands/server';
// Polling importer for Messenger — the workaround while pages_messaging is on
// Standard Access. Meta does NOT deliver `messages` webhooks for the general
// public until App Review approves Advanced Access, but Graph READS of the
// page's conversations work fine with the page token. So we poll the inbox,
// import anything new (idempotent on message id), and draft an AI suggestion
// for fresh inbound texts. Once App Review passes, webhooks take over and this
// poll becomes a no-op safety net (everything it sees will already exist).
//
// Multi-page: every page in the registry (src/lib/messenger/pages.ts) is polled with
// its own token and its own throttle state. The primary page keeps the original
// `messenger_meta/poll_state` doc; extra pages use `poll_state_<pageId>`.
//
// Cost discipline (see working principles): throttled per page (default every 3 min)
// — first in memory, so the WhatsApp-webhook piggyback doesn't read the state doc on
// every call — reads only the newest conversations, and stops early once it reaches
// conversations older than the previous poll.

import { getDb, Timestamp, FieldValue } from '../whatsapp/db';
import { getMessengerPages, getMessengerPageToken, type MessengerPage } from './pages';
import { isAiEnabledBrand } from '../gateway/brands';
import { isSendpulseConfigured, isSpEcho } from './sendpulse';
import { distributeMessengerInbound } from './distribute';
import { graphAttachmentMedia, rehostMessengerMedia } from './media';

const GRAPH = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;

const POLL_INTERVAL_MS = 3 * 60 * 1000; // throttle between polls
// The VPS cron fires every 3 min exactly; a throttle of exactly 3 min made every other
// tick land a few ms short and skip (→ effectively 6 min). Leave a margin.
const THROTTLE_MS = POLL_INTERVAL_MS - 20 * 1000;
const OVERLAP_MS = 60 * 1000; // small overlap so border messages aren't missed
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

interface GraphMessage {
  id: string;
  message?: string;
  created_time: string;
  from?: { id?: string; name?: string };
  attachments?: { data?: Parameters<typeof graphAttachmentMedia>[0][] };
}

type PollResult = { importedMessages: number; importedConversations: number; skipped: boolean };

// Last poll claimed by THIS process, per page. Cross-process truth stays in Firestore.
const memLastPoll = new Map<string, number>();

export async function pollMessengerInbox(opts?: {
  force?: boolean;
}): Promise<PollResult & { pages: Record<string, PollResult> }> {
  const total: PollResult & { pages: Record<string, PollResult> } = {
    importedMessages: 0,
    importedConversations: 0,
    skipped: true,
    pages: {},
  };
  if (process.env.MESSENGER_POLL_DISABLED === 'true') return total;

  for (const page of await getMessengerPages()) {
    let r: PollResult;
    try {
      r = await pollPage(page, opts?.force === true);
    } catch (e) {
      console.error(`[messenger-poll] page ${page.pageId} failed (non-fatal):`, e);
      r = { importedMessages: 0, importedConversations: 0, skipped: false };
    }
    total.pages[page.name || page.pageId] = r;
    total.importedMessages += r.importedMessages;
    total.importedConversations += r.importedConversations;
    if (!r.skipped) total.skipped = false;
  }
  return total;
}

async function pollPage(page: MessengerPage, force: boolean): Promise<PollResult> {
  const PAGE_ID = page.pageId;
  const none = (skipped: boolean): PollResult => ({ importedMessages: 0, importedConversations: 0, skipped });

  if (!force && Date.now() - (memLastPoll.get(PAGE_ID) || 0) < THROTTLE_MS) return none(true);

  const token = await getMessengerPageToken(page);
  if (!token) return none(true);

  const db = getDb();
  const stateRef = db.collection('messenger_meta').doc(page.primary ? 'poll_state' : `poll_state_${PAGE_ID}`);
  const stateSnap = await stateRef.get();
  const toMs = (v: unknown) => (v as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
  const lastPollMs = toMs(stateSnap.data()?.lastPollAt);
  // The cutoff comes from the last poll that actually READ the inbox. A failed Graph call
  // still claims the throttle slot below; when it also moved the cutoff, a message that
  // arrived just before it fell behind the next poll's cutoff and was never imported.
  // State docs from before this field existed fall back to lastPollAt (the old behavior).
  const lastSuccessMs = toMs(stateSnap.data()?.lastSuccessAt) || lastPollMs;

  if (!force && Date.now() - lastPollMs < THROTTLE_MS) {
    memLastPoll.set(PAGE_ID, lastPollMs); // another process polled — no need to re-read for a while
    return none(true);
  }
  // Claim the slot first so concurrent webhook piggybacks don't double-poll.
  memLastPoll.set(PAGE_ID, Date.now());
  const claimedAt = Timestamp.now();
  await stateRef.set({ lastPollAt: claimedAt, pageId: PAGE_ID }, { merge: true });

  const url =
    `${GRAPH()}/${PAGE_ID}/conversations?platform=messenger` +
    `&fields=updated_time,unread_count,participants,messages.limit(10){message,from,created_time,id,attachments{mime_type,name,file_url,image_data,video_data}}` +
    `&limit=15&access_token=${encodeURIComponent(token)}`;
  const readInbox = async () => (await fetch(url)).json();
  let json = await readInbox();
  // Meta intermittently answers this exact query with "Unsupported request - method type:
  // get" (Oct-2026: ~1 poll in 4 on the Cveeez page, a different sub-field each time) —
  // a second try a moment later usually goes through.
  if (json.error) {
    await new Promise((r) => setTimeout(r, 2000));
    json = await readInbox();
  }
  if (json.error) {
    console.error(`[messenger-poll] Graph error (page ${PAGE_ID}):`, json.error?.message);
    return none(false);
  }

  // Runtime settings include the owner’s AI toggle for each page’s brand.
  const aiEnabled = isAiEnabledBrand(page.brandId, await getBrandRegistry());
  const cutoffMs = lastSuccessMs > 0 ? lastSuccessMs - OVERLAP_MS : 0;
  // First poll of a newly connected page imports its recent history — old threads
  // shouldn't all light up as unread.
  const backfill = lastSuccessMs === 0;
  let importedMessages = 0;
  let importedConversations = 0;

  for (const conv of json.data || []) {
    const updatedMs = new Date(conv.updated_time).getTime();
    // List is newest-first — once we reach conversations untouched since the
    // previous poll there is nothing new further down.
    if (cutoffMs && updatedMs <= cutoffMs) break;

    const participants: Array<{ id: string; name?: string }> = conv.participants?.data || [];
    const customer = participants.find((p) => p.id !== PAGE_ID);
    if (!customer) continue;
    const psid = customer.id;
    const clientName = customer.name || '';

    const msgs: GraphMessage[] = (conv.messages?.data || [])
      .filter((m: GraphMessage) => m.id)
      .sort(
        (a: GraphMessage, b: GraphMessage) =>
          new Date(a.created_time).getTime() - new Date(b.created_time).getTime()
      );
    if (!msgs.length) continue;

    let newInThisConv = 0;
    let latestNewInbound: { mid: string } | null = null;
    let newInboundText: string | null = null; // null = no new inbound message in this poll

    for (const m of msgs) {
      const msgRef = db.collection('messenger_messages').doc(m.id);
      if ((await msgRef.get()).exists) continue; // idempotent

      const direction = m.from?.id === psid ? 'inbound' : 'outbound';
      // Our own dashboard reply sent through SendPulse — already saved by the send route.
      if (direction === 'outbound' && (await isSendpulseConfigured()) && (await isSpEcho(psid, m.id, m.message || '', new Date(m.created_time).getTime()))) {
        continue;
      }
      const ts = Timestamp.fromDate(new Date(m.created_time));
      // Attachments used to be dropped here («[مرفق]»). Keep the first one, re-hosted on R2
      // (Meta's link expires); if the copy fails the Meta link is still better than nothing.
      const att = m.attachments?.data?.map(graphAttachmentMedia).find(Boolean) || null;
      const mediaUrl = att ? (await rehostMessengerMedia(att.url, m.id, att.mime)) || att.url : null;
      await msgRef.set({
        conversationId: psid,
        from: direction === 'inbound' ? psid : PAGE_ID,
        to: direction === 'inbound' ? PAGE_ID : psid,
        direction,
        type: att ? att.type : ('text' as const),
        content: att
          ? {
              mediaUrl,
              storedMediaUrl: mediaUrl,
              ...(att.mime ? { mimeType: att.mime } : {}),
              ...(att.fileName ? { fileName: att.fileName } : {}),
              ...(m.message ? { caption: m.message } : {}),
            }
          : { text: m.message || '[مرفق]' },
        status: direction === 'inbound' ? ('delivered' as const) : ('sent' as const),
        timestamp: ts,
        metadata: { psid, polled: true, pageId: PAGE_ID },
        brandId: page.brandId,
        createdAt: ts,
      });
      importedMessages++;
      newInThisConv++;
      if (direction === 'inbound' && m.message) latestNewInbound = { mid: m.id };
      if (direction === 'inbound') newInboundText = m.message || '';
    }

    if (newInThisConv === 0) {
      // The webhook already saved these messages (it delivers since Oct-13-2026) but could not
      // read the customer's profile on Standard Access, so its conversation has no name. This
      // list names them — fill it in (one read, only for threads that changed since last poll).
      if (clientName) {
        const ref = db.collection('messenger_conversations').doc(psid);
        const snap = await ref.get();
        if (snap.exists && !snap.data()?.clientName) await ref.update({ clientName });
      }
      continue;
    }

    const last = msgs[msgs.length - 1];
    const lastDirection = last.from?.id === psid ? 'inbound' : 'outbound';
    const lastInbound = [...msgs].reverse().find((m) => m.from?.id === psid);
    const lastInboundMs = lastInbound ? new Date(lastInbound.created_time).getTime() : 0;
    const inWindow = lastInboundMs > 0 && Date.now() - lastInboundMs < WINDOW_24H_MS;

    const convRef = db.collection('messenger_conversations').doc(psid);
    const convSnap = await convRef.get();
    const base = {
      clientName,
      clientPhone: psid,
      lastMessage: (last.message || '[مرفق]').slice(0, 100),
      lastMessageAt: Timestamp.fromDate(new Date(last.created_time)),
      lastMessageDirection: lastDirection,
      status: 'active',
      source: 'messenger',
      pageId: PAGE_ID,
      brandId: page.brandId,
      isInServiceWindow: inWindow,
      serviceWindowExpiresAt: inWindow ? Timestamp.fromMillis(lastInboundMs + WINDOW_24H_MS) : null,
      updatedAt: Timestamp.now(),
    };
    if (convSnap.exists) {
      await convRef.set(
        {
          ...base,
          // Only bump unread for genuinely new inbound messages.
          ...(lastDirection === 'inbound'
            ? { unreadCount: FieldValue.increment(newInThisConv) }
            // Someone answered from Meta Business Suite = the customer got a reply, so
            // the coverage wait is over (same rule as a gateway reply from the phone).
            : { needsCoverage: false, coverageSince: null }),
          messageCount: FieldValue.increment(newInThisConv),
        },
        { merge: true }
      );
    } else {
      await convRef.set({
        ...base,
        unreadCount: lastDirection === 'inbound' && !(backfill && !inWindow) ? newInThisConv : 0,
        messageCount: msgs.length,
        firstMessageAt: Timestamp.fromDate(new Date(msgs[0].created_time)),
        createdAt: Timestamp.fromDate(new Date(msgs[0].created_time)),
        polled: true,
      });
      importedConversations++;
    }

    // Distribution to moderators, like WhatsApp (src/lib/messenger/distribute.ts). Not for a
    // newly connected page's history — those threads are old, not new work.
    if (!backfill && newInboundText !== null) {
      try {
        await distributeMessengerInbound({ psid, brandId: page.brandId, clientName, messageText: newInboundText });
      } catch (e) {
        console.error('[messenger-poll] distribution failed (non-fatal):', e);
      }
    }

    // Draft a Co-Pilot suggestion for the newest fresh inbound text.
    if (aiEnabled && latestNewInbound && lastDirection === 'inbound') {
      try {
        const { generateAndSaveMessengerSuggestion } = await import('./ai-suggestion');
        await generateAndSaveMessengerSuggestion(psid, latestNewInbound.mid, clientName);
      } catch (e) {
        console.error('[messenger-poll] suggestion failed (non-fatal):', e);
      }
    }
  }

  // Only now does the next poll's cutoff move (see lastSuccessMs above).
  await stateRef.set({ lastSuccessAt: claimedAt }, { merge: true });
  return { importedMessages, importedConversations, skipped: false };
}
