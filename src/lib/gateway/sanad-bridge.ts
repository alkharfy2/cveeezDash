import { sanadLog } from '@/lib/sanad/redact';
import { conversationIdFor } from '@/lib/sanad/funnel/ids';
import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime, readSanadRuntimeFresh } from '@/lib/sanad/config';
import { dispatchSanadOutbox, type DispatchOptions } from '@/lib/sanad/gateway/dispatch';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { processGatewayConversation } from '@/lib/sanad/gateway/worker';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { hasActiveHuman } from '@/lib/whatsapp/ai-policy';
import { fetchWahaMediaBytes, sendWahaTextGuarded, sendWahaFileGuarded } from './waha-client';
import { claimNumberSendSlot, recordGatewayAutoSend, recordGatewayAutoSendFailure } from './gateway-autosend';
import { saveGatewayOutboundMessage } from './save';
import { routeSanadHandoffs } from './sanad-handoff';

export async function runSanadDispatch(opts?: DispatchOptions) {
  // The default production deployment has no allowlisted sessions and does no reads or sends.
  if (!parseGatewaySessions().size) return;
  const db = getAdminDb();
  return dispatchSanadOutbox({ db, now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    runtimeFresh: () => readSanadRuntimeFresh(process.env, db), claimSlot: claimNumberSendSlot,
    recordSuccess: session => recordGatewayAutoSend(session), recordFailure: recordGatewayAutoSendFailure,
    send: (session, address, text, beforeSend) => sendWahaTextGuarded(session, address, text, beforeSend, 'sanad'),
    sendFile: sendWahaFileGuarded,
    get blobStore() { return privateR2Store(); },
    mirror: async ({ entry, conversation, providerMessageId, dryRun }) => {
      await saveGatewayOutboundMessage({ session: entry.session, conversationId: entry.gatewayConversationId,
        brandId: String(conversation.brandId ?? 'unknown'), customerPhone: conversation.clientPhone ?? null,
        customerLid: conversation.clientLid ?? null, channelNumberDisplay: conversation.channelNumberDisplay ?? null,
        text: entry.document ? `${entry.document.caption}\n📄 ملف` : entry.text,
        providerMessageId: dryRun ? `sanad_${entry.id}` : providerMessageId ?? `sanad_${entry.id}`,
        sentBy: 'sanad-system', sentByName: 'سند', automated: true, privacy: 'sanad',
        ...(dryRun ? { sanadDryRun: true } : {}),
      });
    },
  }, opts);
}

export async function runSanadGatewayWorker(conversationId: string, opts?: { debounceMs?: number; dispatch?: boolean }): Promise<void> {
  try {
    if (!parseGatewaySessions().size) return;
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) return;
    await processGatewayConversation({ db: getAdminDb(), blobStore: privateR2Store(), runtime,
      fetchMedia: input => fetchWahaMediaBytes(input.session, input.providerMessageId, input.fileName, input.mimeType, input.maxBytes),
      moderatorActive: brandId => hasActiveHuman(brandId) }, conversationId, opts);
    if (opts?.dispatch !== false) {
      await runSanadDispatch({ gatewayConversationId: conversationId });
      const routed = await routeSanadHandoffs({ gatewayConversationId: conversationId });
      // The payment was found and the subscription runs: the welcome leaves now, not with the next tick.
      if (routed.settled) await runSanadDispatch({ gatewayConversationId: conversationId });
    }
  } catch { logSanadBridgeFailure(conversationId); }
}

export function logSanadBridgeFailure(conversationId: string): void {
  let convId: string | undefined;
  try { convId = conversationIdFor('gateway', conversationId); } catch { /* missing HMAC key */ }
  sanadLog.error('gateway-bridge', 'worker_failed', { stage: 'worker_dispatch', convId });
}
