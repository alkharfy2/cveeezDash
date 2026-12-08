import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import type { sendOwnerWhatsApp } from '@/lib/notify/staff-sender';
import { redactForLog, sanadLog } from '../redact';
import type { SanadRuntime } from '../config';

export interface OpsAlert { key: string; titleAr: string; bodyAr: string; link?: string }
export interface OpsAlertDeps {
  db: Firestore;
  runtime?: SanadRuntime;
  env?: Record<string, string | undefined>;
  alertOwner?: typeof sendOwnerWhatsApp;
  adminIds?: () => Promise<string[]>;
  bell?: (userId: string, alert: OpsAlert) => Promise<void>;
  push?: (alert: OpsAlert) => Promise<void>;
}
// No raw key (which can include an opaque conversation id), text, or customer id is persisted.
export const opsAlertId = (key: string) => createHash('sha256').update(key).digest('hex');
export function safeOpsText(text: string): string {
  return redactForLog(text);
}

/** Fixed operational copy and counts only. Never pass CV/profile text or provider error messages.
 * Claim once before I/O; channels run independently. Ambiguous delivery is never replayed. */
export async function alertOps(deps: OpsAlertDeps, input: OpsAlert, options: { whatsapp?: boolean } = {}): Promise<void> {
  try {
    const ref = deps.db.doc(`sanad_ops_alerts/${opsAlertId(input.key)}`);
    const claimed = await deps.db.runTransaction(async tx => {
      if ((await tx.get(ref)).exists) return false;
      tx.create(ref, { atMs: Date.now() });
      return true;
    });
    if (!claimed) return;
    const alert = { ...input, titleAr: safeOpsText(input.titleAr), bodyAr: safeOpsText(input.bodyAr),
      link: input.link?.startsWith('/dashboard/') ? input.link : '/dashboard/sanad/daily' };
    const channel = async (name: string, work: () => Promise<unknown>) => {
      try { await work(); }
      catch { sanadLog.error('ops:alert', 'channel_failed', { channel: name }); }
    };
    await Promise.all([
      channel('bell', async () => {
        const admins = await (deps.adminIds ?? (await import('@/lib/push-fcm')).getAdminUserIds)();
        const results = await Promise.allSettled(admins.map(async userId => {
          if (deps.bell) return deps.bell(userId, alert);
          // Same document shape as the client helper in src/lib/notifications.ts, written with the Admin SDK.
          await deps.db.collection('notifications').add({ userId, title: alert.titleAr, message: alert.bodyAr,
            link: alert.link, isRead: false, createdAt: new Date(), type: 'system' });
        }));
        if (results.some(r => r.status === 'rejected')) throw new Error('bell_failed');
      }),
      channel('push', async () => {
        if (deps.push) return deps.push(alert);
        await (await import('@/lib/push-fcm')).sendPushToUsers({ userIds: [], includeAdmins: true,
          title: alert.titleAr, body: alert.bodyAr, link: alert.link });
      }),
      ...(options.whatsapp === false ? [] : [channel('whatsapp', async () => {
        const send = deps.alertOwner ?? (await import('@/lib/notify/staff-sender')).sendOwnerWhatsApp;
        const result = await send(`${alert.titleAr}\n${alert.bodyAr}\nhttps://dash.cveeez.net${alert.link}`,
          { kind: 'ops_alert', ref: opsAlertId(input.key) });
        if (!result.ok) throw new Error('whatsapp_failed');
      })]),
    ]);
  } catch { sanadLog.error('ops:alert', 'alert_failed'); }
}
