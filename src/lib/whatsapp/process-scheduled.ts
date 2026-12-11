import { assertRecipientNotSuppressed } from '../gateway/suppression';
import { getDb, Timestamp } from './db';
import { saveOutboundMessage } from './messages';

/**
 * Drains scheduled_messages whose scheduledAt has elapsed.
 * Called from:
 *   1. Daily cron (/api/cron/process-scheduled)
 *   2. Webhook after() — opportunistic processing on inbound activity
 *      so task-status templates fire close to their 5-min target without
 *      needing a sub-daily Vercel cron (which Hobby plan disallows).
 */
export async function processDueScheduledMessages(limit = 30): Promise<{ sent: number; errors: number }> {
  const db = getDb();
  const now = Timestamp.now();
  let sent = 0;
  let errors = 0;

  const snap = await db.collection('scheduled_messages')
    .where('status', '==', 'pending')
    .where('scheduledAt', '<=', now)
    .limit(limit)
    .get();

  if (snap.empty) return { sent: 0, errors: 0 };

  for (const doc of snap.docs) {
    const msg = doc.data();
    try {
      const phone = msg.to;
      await assertRecipientNotSuppressed({ to: phone, db });
      if (msg.type === 'text' && msg.content?.text) {
        if (msg.conversationId) {
          const convSnap = await db.collection('whatsapp_conversations').doc(msg.conversationId).get();
          const conv = convSnap.data();
          const windowExpires = conv?.serviceWindowExpiresAt?.toMillis?.() || 0;
          if (!windowExpires || windowExpires <= now.toMillis()) {
            await doc.ref.update({ status: 'failed', errorMessage: 'window_closed' });
            errors++;
            continue;
          }
        }
        const { sendTextMessage } = await import('@/lib/whatsapp-api');
        const waMessageId = await sendTextMessage(phone, msg.content.text);
        await saveOutboundMessage({
          to: phone,
          type: 'text',
          content: { text: msg.content.text },
          waMessageId,
          sentBy: msg.createdBy || 'scheduled',
          automated: true, // queued earlier by a human — not someone replying now
        });
      } else if (msg.type === 'template' && msg.content?.templateName) {
        const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
        const waMessageId = await sendTemplateMessage(
          phone,
          msg.content.templateName,
          msg.content.languageCode || 'ar',
          msg.content.components,
        );
        await saveOutboundMessage({
          to: phone,
          type: 'template',
          content: { templateName: msg.content.templateName },
          waMessageId,
          sentBy: msg.createdBy || 'scheduled',
          automated: true, // queued earlier by a human — not someone replying now
        });
      } else {
        await doc.ref.update({ status: 'failed', errorMessage: 'unsupported message type' });
        errors++;
        continue;
      }
      await doc.ref.update({ status: 'sent', sentAt: Timestamp.now() });
      sent++;
    } catch (err) {
      console.error(`scheduled msg ${doc.id} failed:`, err);
      await doc.ref.update({
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : 'unknown',
      });
      errors++;
    }
  }

  return { sent, errors };
}
