import { getFirestore } from 'firebase-admin/firestore';

const DISCLOSURE_TEXT = `_🤖 رد آلي — لو حابب تتكلم مع خدمة العملاء اكتب "خدمة عملاء"_

`;

const DISCLOSURE_FIELD = 'aiDisclosureSent';

/**
 * Returns the disclosure text if it hasn't been sent yet for this conversation,
 * and marks it as sent. The caller prepends this to the first AI reply.
 */
export async function getDisclosureIfFirstTime(conversationId: string): Promise<string> {
  if (!conversationId) return '';
  try {
    const db = getFirestore();
    const ref = db.collection('whatsapp_conversations').doc(conversationId);
    const snap = await ref.get();
    const data = snap.data();
    if (data?.[DISCLOSURE_FIELD] === true) return '';

    // Mark as sent BEFORE we return — so concurrent webhooks don't send it twice
    await ref.update({ [DISCLOSURE_FIELD]: true });
    return DISCLOSURE_TEXT;
  } catch {
    return '';
  }
}
