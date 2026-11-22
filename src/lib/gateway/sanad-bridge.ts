import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime } from '@/lib/sanad/config';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { processGatewayConversation } from '@/lib/sanad/gateway/worker';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { hasActiveHuman } from '@/lib/whatsapp/ai-policy';
import { fetchWahaMediaBytes } from './waha-client';

export async function runSanadGatewayWorker(conversationId: string, opts?: { debounceMs?: number }): Promise<void> {
  try {
    if (!parseGatewaySessions().size) return;
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) return;
    await processGatewayConversation({ db: getAdminDb(), blobStore: privateR2Store(), runtime,
      fetchMedia: input => fetchWahaMediaBytes(input.session, input.providerMessageId, input.fileName, input.mimeType, input.maxBytes),
      moderatorActive: brandId => hasActiveHuman(brandId) }, conversationId, opts);
  } catch (error) { console.error('[sanad-bridge] worker failed', error instanceof Error ? error.name : 'UnknownError'); }
}
