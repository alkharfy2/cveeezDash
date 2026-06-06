import { after } from 'next/server';
import { uploadInboundMedia } from '@/lib/whatsapp-firestore';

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

      // Auto-transcribe voice notes — saves transcription to message so AI can reply
      if (msg.audio?.id && uploadedUrl && conversationId) {
        try {
          const { transcribeAudio } = await import('@/lib/audio-transcribe');
          const transcript = await transcribeAudio(uploadedUrl, msg.audio.mime_type || 'audio/ogg');
          if (transcript) {
            const { getFirestore: getFsTr } = await import('firebase-admin/firestore');
            const dbTr = getFsTr();
            // The inbound message doc is keyed BY the wamid (saveInboundMessage uses
            // .doc(msg.id)) and has NO `waMessageId` field — so a where() query never
            // matched and the transcript was silently dropped. Write directly by id.
            await dbTr.collection('whatsapp_messages').doc(messageWamid)
              .set({ content: { transcription: transcript } }, { merge: true });
            await dbTr.collection('whatsapp_conversations').doc(conversationId).update({
              lastMessage: `🎤 ${transcript.slice(0, 80)}`,
            });
            console.log(`[transcribe] saved transcription for ${messageWamid}: ${transcript.slice(0, 40)}...`);
          }
        } catch (trErr) {
          console.error('Audio transcription error (non-fatal):', trErr);
        }
      }
    } catch (err) {
      console.error('after() media upload error:', err);
    }
  });
}
