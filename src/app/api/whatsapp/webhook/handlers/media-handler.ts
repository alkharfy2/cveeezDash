import { after } from 'next/server';
import { uploadInboundMedia } from '@/lib/whatsapp-firestore';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function scheduleMediaProcessing(msg: any, messageWamid: string, waId: string, conversationId: string): void {
  const mediaId = msg.image?.id || msg.video?.id || msg.audio?.id || msg.document?.id || msg.sticker?.id;
  const mimeType = msg.image?.mime_type || msg.video?.mime_type || msg.audio?.mime_type || msg.document?.mime_type || msg.sticker?.mime_type;
  if (!mediaId) return;

  after(async () => {
    try {
      const uploadedUrl = await uploadInboundMedia(messageWamid, mediaId, mimeType);

      // Auto-analyze payment screenshots for image messages
      if (msg.image?.id && uploadedUrl && conversationId) {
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
