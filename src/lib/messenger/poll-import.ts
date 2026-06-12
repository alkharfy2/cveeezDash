// Polling importer for Messenger — the workaround while pages_messaging is on
// Standard Access. Meta does NOT deliver `messages` webhooks for the general
// public until App Review approves Advanced Access, but Graph READS of the
// page's conversations work fine with the page token. So we poll the inbox,
// import anything new (idempotent on message id), and draft an AI suggestion
// for fresh inbound texts. Once App Review passes, webhooks take over and this
// poll becomes a no-op safety net (everything it sees will already exist).
//
// Cost discipline (see working principles): throttled via a single state doc
// (default every 3 min), reads only the newest conversations, and stops early
// once it reaches conversations older than the previous poll.

import { getDb, Timestamp, FieldValue } from '../whatsapp/db';

const GRAPH = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;
const PAGE_ID = () => (process.env.MESSENGER_PAGE_ID || '').trim();
const PAGE_TOKEN = () => (process.env.MESSENGER_PAGE_ACCESS_TOKEN || '').trim();

const POLL_INTERVAL_MS = 3 * 60 * 1000; // throttle between polls
const OVERLAP_MS = 60 * 1000; // small overlap so border messages aren't missed
const WINDOW_24H_MS = 24 * 60 * 60 * 1000;

interface GraphMessage {
  id: string;
  message?: string;
  created_time: string;
  from?: { id?: string; name?: string };
}

export async function pollMessengerInbox(opts?: {
  force?: boolean;
}): Promise<{ importedMessages: number; importedConversations: number; skipped: boolean }> {
  if (!PAGE_ID() || !PAGE_TOKEN()) return { importedMessages: 0, importedConversations: 0, skipped: true };
  if (process.env.MESSENGER_POLL_DISABLED === 'true') return { importedMessages: 0, importedConversations: 0, skipped: true };

  const db = getDb();
  const stateRef = db.collection('messenger_meta').doc('poll_state');
  const stateSnap = await stateRef.get();
  const lastPollMs = stateSnap.exists
    ? (stateSnap.data()?.lastPollAt as { toMillis?: () => number } | undefined)?.toMillis?.() || 0
    : 0;

  if (!opts?.force && Date.now() - lastPollMs < POLL_INTERVAL_MS) {
    return { importedMessages: 0, importedConversations: 0, skipped: true };
  }
  // Claim the slot first so concurrent webhook piggybacks don't double-poll.
  await stateRef.set({ lastPollAt: Timestamp.now() }, { merge: true });

  const url =
    `${GRAPH()}/${PAGE_ID()}/conversations?platform=messenger` +
    `&fields=updated_time,unread_count,participants,messages.limit(10){message,from,created_time,id}` +
    `&limit=15&access_token=${PAGE_TOKEN()}`;
  const res = await fetch(url);
  const json = await res.json();
  if (json.error) {
    console.error('[messenger-poll] Graph error:', json.error?.message);
    return { importedMessages: 0, importedConversations: 0, skipped: false };
  }

  const cutoffMs = lastPollMs > 0 ? lastPollMs - OVERLAP_MS : 0;
  let importedMessages = 0;
  let importedConversations = 0;

  for (const conv of json.data || []) {
    const updatedMs = new Date(conv.updated_time).getTime();
    // List is newest-first — once we reach conversations untouched since the
    // previous poll there is nothing new further down.
    if (cutoffMs && updatedMs <= cutoffMs) break;

    const participants: Array<{ id: string; name?: string }> = conv.participants?.data || [];
    const customer = participants.find((p) => p.id !== PAGE_ID());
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

    for (const m of msgs) {
      const msgRef = db.collection('messenger_messages').doc(m.id);
      if ((await msgRef.get()).exists) continue; // idempotent

      const direction = m.from?.id === psid ? 'inbound' : 'outbound';
      const ts = Timestamp.fromDate(new Date(m.created_time));
      await msgRef.set({
        conversationId: psid,
        from: direction === 'inbound' ? psid : PAGE_ID(),
        to: direction === 'inbound' ? PAGE_ID() : psid,
        direction,
        type: 'text' as const,
        content: { text: m.message || '[مرفق]' },
        status: direction === 'inbound' ? ('delivered' as const) : ('sent' as const),
        timestamp: ts,
        metadata: { psid, polled: true },
        createdAt: ts,
      });
      importedMessages++;
      newInThisConv++;
      if (direction === 'inbound' && m.message) latestNewInbound = { mid: m.id };
    }

    if (newInThisConv === 0) continue;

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
            : {}),
          messageCount: FieldValue.increment(newInThisConv),
        },
        { merge: true }
      );
    } else {
      await convRef.set({
        ...base,
        unreadCount: lastDirection === 'inbound' ? newInThisConv : 0,
        messageCount: msgs.length,
        firstMessageAt: Timestamp.fromDate(new Date(msgs[0].created_time)),
        createdAt: Timestamp.fromDate(new Date(msgs[0].created_time)),
        polled: true,
      });
      importedConversations++;
    }

    // Draft a Co-Pilot suggestion for the newest fresh inbound text.
    if (latestNewInbound && lastDirection === 'inbound') {
      try {
        const { generateAndSaveMessengerSuggestion } = await import('./ai-suggestion');
        await generateAndSaveMessengerSuggestion(psid, latestNewInbound.mid, clientName);
      } catch (e) {
        console.error('[messenger-poll] suggestion failed (non-fatal):', e);
      }
    }
  }

  return { importedMessages, importedConversations, skipped: false };
}
