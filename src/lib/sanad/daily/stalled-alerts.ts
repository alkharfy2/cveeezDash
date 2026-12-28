import { erasureActive } from '../funnel/erasure';
import type { Firestore } from 'firebase-admin/firestore';
import type { sendOwnerWhatsApp } from '@/lib/notify/staff-sender';
import { sanadLog } from '../redact';
import { dailyReasonLabels } from './reason-labels';
import type { Allocation } from '../alloc/types';
import type { Conversation } from '../funnel/store';
import { DIGESTS, digestIdFor, digestSkipReason } from './store';
import { alertOps, type OpsAlertDeps } from '../ops/alert';

type SystemSkip = 'awaiting_translation' | 'no_ready_items' | 'unavailable';
export function isSystemDigestSkip(reason: string | undefined): reason is SystemSkip {
  // unavailable means the digest is missing/not built at the funnel commit, not a customer choice.
  return reason === 'awaiting_translation' || reason === 'no_ready_items' || reason === 'unavailable';
}

/** What the owner can match on «متابعة اليوم»: the last 4 digits of the gateway chat, else a short id (never the shared `gateway_` prefix). */
export function stalledCustomerRef(convId: string, gatewayConversationId?: string | null): string {
  const digits = gatewayConversationId?.match(/\d{7,}/g)?.at(-1);
  return digits ? `…${digits.slice(-4)}` : convId.replace(/^[a-z]+_/, '').slice(0, 8);
}

/** Caller applies daily/runtime/day/transport gates using its existing reads. No customer content is stored. */
export async function alertDailyStalled(deps: OpsAlertDeps, input:
  { ymd: string; atMs: number; test: boolean } & (
    { convId: string; reason: SystemSkip | 'preparation_failed' | 'digest_missing' | 'held_by_team'; customerRef?: string } |
    { convId?: never; reason: 'allocation_pending' }
  )): Promise<void> {
  const kind = input.convId ? 'daily_stalled' : 'daily_alloc_pending';
  const id = input.convId ? `${kind}_${input.convId}_${input.ymd}` : `${kind}_${input.ymd}`;
  const ref = deps.db.doc(`sanad_alerts/${id}`);
  try {
    const claimed = await deps.db.runTransaction(async tx => {
      const previous = (await tx.get(ref)).data();
      if (previous) {
        // Only a definite failure is retryable. Ambiguous sends retain their claim.
        if (previous.sent || previous.retryAtMs == null || previous.retryAtMs > input.atMs) return false;
        tx.update(ref, { retryAtMs: null });
        return true;
      }
      tx.create(ref, { kind, ymd: input.ymd, ...(input.convId ? { convId: input.convId } : {}),
        reason: input.reason, atMs: input.atMs, sent: false });
      return true;
    });
    if (!claimed) return;
    const subject = input.convId ? `قايمة النهارده ماطلعتش لمشترك (${input.customerRef ?? stalledCustomerRef(input.convId)})` : 'قوايم النهارده مستنية توزيع الوظائف';
    const text = `⚠️ سند${input.test ? ' 🧪' : ''}: ${subject}\nالسبب: ${dailyReasonLabels[input.reason]}\nافتح «متابعة اليوم»: https://dash.cveeez.net/dashboard/sanad/daily`;
    await alertOps(deps, { key: id, titleAr: '⚠️ سند: المتابعة اليومية متوقفة',
      bodyAr: `${subject}\nالسبب: ${dailyReasonLabels[input.reason]}`, link: '/dashboard/sanad/daily' }, { whatsapp: false });
    let sent = false, definiteFailure = false;
    try {
      const send = deps.alertOwner ?? (await import('@/lib/notify/staff-sender')).sendOwnerWhatsApp;
      sent = (await send(text, { kind, ref: id })).ok;
      definiteFailure = !sent;
    } catch {
      sanadLog.error('daily:alert', 'send_failed', { kind, reason: input.reason });
    }
    await ref.update({ sent, retryAtMs: definiteFailure ? input.atMs + 5 * 60_000 : null });
  } catch {
    sanadLog.error('daily:alert', 'alert_failed', { kind, reason: input.reason });
  }
}

/** Inspect one existing allocation-query page, after builds had a chance to finish.
 * Caller applies runtime/day/scope/customer-kill gates. Point reads only, at most 200 conversations.
 */
export async function alertMissingDailyDigests(deps: { db: Firestore; alertOwner?: typeof sendOwnerWhatsApp },
  allocations: readonly Allocation[], input: { ymd: string; atMs: number; digestAtMs: number }): Promise<void> {
  if (input.atMs < input.digestAtMs + 60 * 60_000) return;
  const reserved = allocations.filter(a => a.state === 'reserved' && a.digestYmd === input.ymd);
  const convIds = [...new Set(reserved.map(a => a.convId))].slice(0, 200);
  if (!convIds.length) return;
  const digests = await deps.db.getAll(...convIds.map(id => deps.db.collection(DIGESTS).doc(digestIdFor(id, input.ymd))));
  const missing = convIds.filter((_, i) => !digests[i].exists);
  if (!missing.length) return;
  const conversations = await deps.db.getAll(...missing.map(id => deps.db.doc(`sanad_conversations/${id}`)));
  for (const [i, convId] of missing.entries()) {
    const conv = conversations[i].data() as Conversation | undefined;
    if (!conv || conv.transport === 'sim' || erasureActive(conv.state, conv.purge) || digestSkipReason(conv.state)) continue;
    await alertDailyStalled(deps, { ymd: input.ymd, atMs: input.atMs, convId, reason: 'digest_missing',
      test: reserved.some(a => a.convId === convId && a.scope === 'test'),
      customerRef: stalledCustomerRef(convId, conv.gateway?.conversationId) });
  }
}
