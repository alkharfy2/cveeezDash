/**
 * After a customer connects Gmail: one confirmation through the ordinary funnel runner (STOP,
 * ownership and the gateway caps all apply), naming the address so a wrong connection is noticed.
 * Staff smoke connections send nothing.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { SanadRuntime } from '../config';
import { runFunnelTurn } from '../funnel/runner';
import type { Conversation } from '../funnel/store';
import { sanadLog } from '../redact';
import type { SanadBlobStore } from '../storage/blob-store';

const noFiles: SanadBlobStore = {
  put: () => Promise.reject(new Error('no files in a Gmail confirmation turn')),
  get: () => Promise.reject(new Error('no files in a Gmail confirmation turn')),
  delete: () => Promise.reject(new Error('no files in a Gmail confirmation turn')),
};

export async function afterGmailConnected(db: Firestore, outcome: { kind: 'customer' | 'staff' | 'reviewer'; ownerId: string; email: string },
  opts: { nowMs: number; env?: Record<string, string | undefined>; runtime?: SanadRuntime; attempts?: number; waitMs?: number }): Promise<'sent' | 'skipped' | 'busy'> {
  if (outcome.kind !== 'customer') return 'skipped';
  try {
    const conv = (await db.doc(`sanad_conversations/${outcome.ownerId}`).get()).data() as Conversation | undefined;
    if (!conv) return 'skipped';
    for (let i = 0; i < (opts.attempts ?? 3); i++) {
      const nowMs = opts.nowMs + i * (opts.waitMs ?? 700);
      const r = await runFunnelTurn({ db, blobStore: noFiles, env: opts.env, nowMs, runtime: opts.runtime }, {
        transport: conv.transport, existingConvId: outcome.ownerId, chatKey: '', numberKey: '',
        input: { kind: 'gmail_connected', email: outcome.email, atMs: nowMs },
        ...(conv.gateway ? { gateway: { gatewayConversationId: conv.gateway.conversationId, session: conv.gateway.session,
          workId: null, messageDocId: null, storedFileId: null } } : {}),
      });
      if (r.status !== 'busy') return r.status === 'ok' ? 'sent' : 'skipped';
      await new Promise(resolve => setTimeout(resolve, opts.waitMs ?? 700));
    }
    return 'busy';
  } catch {
    sanadLog.warn('gmail:notify', 'connected_notice_failed');
    return 'skipped';
  }
}
