import type { WhatsAppMessageType } from '@/lib/types/whatsapp';
import type { InboundKind } from '../funnel/types';
import { isDocx } from '../funnel/docx-text';
export const SANAD_GATEWAY_WORK_COLLECTION = 'sanad_gateway_work';
export const SANAD_GATEWAY_ALIASES_COLLECTION = 'sanad_gateway_aliases';
export function gatewayInboundKind(type: WhatsAppMessageType, mimeType: string | null): InboundKind {
  switch (type) {
    case 'text': return 'text';
    case 'image': return 'image';
    case 'document': return mimeType?.split(';', 1)[0].trim().toLowerCase() === 'application/pdf' || isDocx(mimeType) ? 'pdf' : 'file';
    case 'audio': return 'voice';
    default: return 'other';
  }
}
export interface GatewayWorkItem {
  session: string; gatewayConversationId: string; messageDocId: string; inboundId: string; atMs: number; kind: InboundKind;
  status: 'pending' | 'done' | 'skipped'; attempts: number; createdAtMs: number; updatedAtMs: number;
  quotedRef?: string; seq?: number; doneAtMs?: number; reason?: 'stale' | 'erased' | 'worker_failed' | 'merged'; lastError?: string;
  nextAttemptAt?: number;
  /** Queued again on purpose for a customer nobody answered (unanswered.ts): its age is known, never «stale». */
  replay?: true;
  /** Undefined on legacy work: classify from the message before applying a retry ceiling. */
  control?: 'stop' | 'erasure' | 'gmail_disconnect' | null;
}
export function buildGatewayWorkItem(input: Pick<GatewayWorkItem,
  'session' | 'gatewayConversationId' | 'messageDocId' | 'inboundId' | 'atMs' | 'kind' | 'quotedRef' | 'control'>, nowMs: number): GatewayWorkItem {
  return { ...input, status: 'pending', attempts: 0, createdAtMs: nowMs, updatedAtMs: nowMs };
}
