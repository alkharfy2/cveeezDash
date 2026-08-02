import { after } from 'next/server';
import { uploadInboundMedia } from '@/lib/whatsapp-firestore';
import { isAutoTranscribeDisabled } from '@/lib/transcribe-message';

// Payment-intent keywords (Arabic + English) used to decide whether an inbound image
// is plausibly a payment screenshot worth running the (expensive) vision model on.
const PAYMENT_KEYWORDS = [
  'دفع', 'دفعت', 'تحويل', 'حولت', 'حوّلت', 'حوالة', 'ايصال', 'إيصال', 'وصل',
  'فيزا', 'انستا', 'انستاباي', 'instapay', 'vodafone', 'فودافون', 'اتصالات',
  'اورنج', 'محفظة', 'كاش', 'cash', 'جنيه', 'ريال', 'egp', 'sar',
  'paid', 'payment', 'receipt', 'transfer', 'تم الدفع', 'تم التحويل',
];

/**
 * Cheap pre-filter so we only run the multimodal payment analyzer on images that are
 * plausibly payment proofs. Returns true when the caption hints at payment OR the
 * client has an outstanding (unpaid/partial) task — the same signal the analyzer matches
 * against. Fail-OPEN (returns true) on any error so we never silently miss a real payment.
 */
async function looksLikePaymentImage(caption: string, waId: string): Promise<boolean> {
  if (process.env.DISABLE_PAYMENT_PREFILTER === 'true') return true;

  const lc = (caption || '').toLowerCase();
  if (PAYMENT_KEYWORDS.some((k) => lc.includes(k))) return true;

  try {
    const { getFirestore } = await import('firebase-admin/firestore');
    const db = getFirestore();
    const normalized = waId.startsWith('+') ? waId : `+${waId}`;
    const stripped = waId.replace('+', '');
    for (const phone of [normalized, stripped]) {
      const snap = await db
        .collection('tasks')
        .where('clientPhone', '==', phone)
        .where('paymentStatus', 'in', ['unpaid', 'partial'])
        .limit(1)
        .get();
      if (!snap.empty) return true;
    }
    return false;
  } catch (err) {
    console.warn('[payment-prefilter] check failed — analyzing image to be safe:', err);
    return true; // fail-open
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function scheduleMediaProcessing(msg: any, messageWamid: string, waId: string, conversationId: string): void {
  const mediaId = msg.image?.id || msg.video?.id || msg.audio?.id || msg.document?.id || msg.sticker?.id;
  const mimeType = msg.image?.mime_type || msg.video?.mime_type || msg.audio?.mime_type || msg.document?.mime_type || msg.sticker?.mime_type;
  if (!mediaId) return;

  after(async () => {
    try {
      const uploadedUrl = await uploadInboundMedia(messageWamid, mediaId, mimeType);

      // Auto-analyze payment screenshots for image messages — but only when the image
      // is plausibly a payment proof (caption keyword or an outstanding task). This
      // avoids paying for a full vision inference on every CV photo / meme / profile pic.
      if (msg.image?.id && uploadedUrl && conversationId) {
        const shouldAnalyze = await looksLikePaymentImage(msg.image?.caption || '', waId);
        if (shouldAnalyze) {
          try {
            const { analyzeAndProcessPayment } = await import('@/lib/payment-analyzer');
            await analyzeAndProcessPayment({
              imageUrl: uploadedUrl,
              conversationId,
              messageId: messageWamid,
            });
          } catch (paymentErr) {
            console.error('Payment analysis error (non-fatal):', paymentErr);
          }
        } else {
          console.log(`[payment-prefilter] skipped vision analysis for ${conversationId} — no payment signal`);
        }
      }

      // Auto-transcribe voice notes — saves transcription to message so AI can reply.
      // Shared with the gateway path + the manual retry button (src/lib/transcribe-message.ts):
      // it writes the doc BY ID (the inbound doc is keyed by the wamid and has no `waMessageId`
      // field, so an old where() query never matched and the transcript was silently dropped),
      // records failed attempts so the UI can offer a retry, and only refreshes the thread
      // preview when this voice note is still the newest message.
      if (msg.audio?.id && uploadedUrl && conversationId && !isAutoTranscribeDisabled()) {
        try {
          const { transcribeAndStore } = await import('@/lib/transcribe-message');
          await transcribeAndStore({
            messagesCollection: 'whatsapp_messages',
            messageDocId: messageWamid,
            audioUrl: uploadedUrl,
            mimeType: msg.audio.mime_type || 'audio/ogg',
            conversationsCollection: 'whatsapp_conversations',
            conversationId,
            messageTsMs: msg.timestamp ? Number(msg.timestamp) * 1000 : Date.now(),
          });
        } catch (trErr) {
          console.error('Audio transcription error (non-fatal):', trErr);
        }
      }
    } catch (err) {
      console.error('after() media upload error:', err);
    }
  });
}
