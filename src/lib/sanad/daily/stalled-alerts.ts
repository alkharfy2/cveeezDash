import type { Firestore } from 'firebase-admin/firestore';
import type { sendOwnerWhatsApp } from '@/lib/notify/staff-sender';
import { sanadLog } from '../redact';
import { dailyReasonLabels } from './reason-labels';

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
export async function alertDailyStalled(deps: { db: Firestore; alertOwner?: typeof sendOwnerWhatsApp }, input:
  { ymd: string; atMs: number; test: boolean } & (
    { convId: string; reason: SystemSkip | 'preparation_failed'; customerRef?: string } |
    { convId?: never; reason: 'allocation_pending' }
  )): Promise<void> {
  const kind = input.convId ? 'daily_stalled' : 'daily_alloc_pending';
  const id = input.convId ? `${kind}_${input.convId}_${input.ymd}` : `${kind}_${input.ymd}`;
  const ref = deps.db.doc(`sanad_alerts/${id}`);
  try {
    const claimed = await deps.db.runTransaction(async tx => {
      if ((await tx.get(ref)).exists) return false;
      tx.create(ref, { kind, ymd: input.ymd, ...(input.convId ? { convId: input.convId } : {}),
        reason: input.reason, atMs: input.atMs, sent: false });
      return true;
    });
    if (!claimed) return;
    const subject = input.convId ? `قايمة النهارده ماطلعتش لمشترك (${input.customerRef ?? stalledCustomerRef(input.convId)})` : 'قوايم النهارده مستنية توزيع الوظائف';
    const text = `⚠️ سند${input.test ? ' 🧪' : ''}: ${subject}\nالسبب: ${dailyReasonLabels[input.reason]}\nافتح «متابعة اليوم»: https://dash.cveeez.net/dashboard/sanad/daily`;
    let sent = false;
    try {
      const send = deps.alertOwner ?? (await import('@/lib/notify/staff-sender')).sendOwnerWhatsApp;
      sent = (await send(text, { kind, ref: id })).ok;
    } catch {
      sanadLog.error('daily:alert', 'send_failed', { kind, reason: input.reason });
    }
    // A failed attempt keeps its claim; later ticks must never spam the owner.
    await ref.update({ sent });
  } catch {
    sanadLog.error('daily:alert', 'alert_failed', { kind, reason: input.reason });
  }
}
