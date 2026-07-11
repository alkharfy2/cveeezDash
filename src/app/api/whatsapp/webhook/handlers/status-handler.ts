import { updateMessageStatus } from '@/lib/whatsapp-firestore';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleStatusUpdates(value: any): Promise<void> {
  if (!value.statuses?.length) return;

  for (const status of value.statuses) {
    const messageId = status.id;
    const statusValue = status.status;
    const errorCode = status.errors?.[0]?.code;
    const errorMessage = status.errors?.[0]?.title;

    if (!messageId || !statusValue) continue;

    if (statusValue === 'failed') {
      console.error(`[WEBHOOK FAILED] msgId=${messageId} errorCode=${errorCode} errorMsg=${errorMessage} fullErrors=${JSON.stringify(status.errors)}`);
    }

    await updateMessageStatus(messageId, statusValue, errorCode, errorMessage);

    // Update broadcast recipient status
    try {
      const { findRecipientByMessageId, updateRecipientStatus, incrementBroadcastStat } = await import('@/lib/broadcast-service');
      const recipient = await findRecipientByMessageId(messageId);
      if (recipient) {
        const statusMap: Record<string, string> = {
          sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed',
        };
        const newStatus = statusMap[statusValue];
        if (newStatus) {
          const extra: Record<string, unknown> = {};
          if (statusValue === 'delivered') extra.deliveredAt = new Date();
          if (statusValue === 'read') extra.readAt = new Date();
          if (statusValue === 'failed') { extra.errorCode = errorCode; extra.errorMessage = errorMessage; }
          if (status.pricing) {
            extra.pricing = {
              billable: status.pricing.billable ?? false,
              category: status.pricing.category || 'marketing',
              model: status.pricing.pricing_model || 'PMP',
            };
          }
          await updateRecipientStatus(
            recipient.broadcastId,
            recipient.recipientId,
            newStatus as 'sent' | 'delivered' | 'read' | 'failed',
            extra
          );
          await incrementBroadcastStat(recipient.broadcastId, statusValue);

          // Stat reconciliation: a recipient is optimistically counted in stats.sent at
          // send time (route.ts). When an async failure (e.g. 131053 media-fetch) flips it
          // to 'failed', undo that optimistic 'sent' increment so counters don't double-count.
          // Guard: only decrement when the PRIOR status was a sent-state — prevents a
          // double-decrement if 'failed' webhooks arrive more than once for the same message.
          if (newStatus === 'failed') {
            const priorStatus = (recipient as { status?: string }).status;
            if (priorStatus === 'sent' || priorStatus === 'delivered' || priorStatus === 'read') {
              await incrementBroadcastStat(recipient.broadcastId, 'sent', -1);
            }
          }
        }
      }
    } catch (broadcastErr) {
      console.error('Broadcast status update error (non-fatal):', broadcastErr);
    }

    if (statusValue === 'failed') {
      console.error(`WhatsApp message failed: ${messageId} — error ${errorCode}: ${errorMessage}`);
    }
  }
}
