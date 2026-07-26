import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { sendPushToUsers } from './push-fcm';

export type EmotionalTone = 'curious' | 'hesitant' | 'urgent' | 'frustrated' | 'ready_to_buy' | 'neutral';

const NEGATIVE_TONES: EmotionalTone[] = ['frustrated', 'hesitant'];
const NEGATIVE_STREAK_THRESHOLD = 3; // 3 consecutive negative tones → alert admin

interface ToneEntry {
  tone: EmotionalTone;
  at: Timestamp;
}

/**
 * Records the emotional tone of a conversation after each AI reply.
 * Tracks history; alerts admin on sustained negative streak.
 */
export async function trackTone(conversationId: string, tone: EmotionalTone, clientName?: string): Promise<void> {
  if (getApps().length === 0) return;
  if (!conversationId) return;

  try {
    const db = getFirestore();
    const ref = db.collection('whatsapp_conversations').doc(conversationId);

    // ONE read, then ONE write. This used to be a write (arrayUnion), then a read, then
    // a second write to trim the array back to 10, then sometimes a third for the alert
    // flag — up to three writes to the conversation document per inbound message. That
    // document sits at the top of the `orderBy('lastMessageAt','desc')` window of every
    // open dashboard, so each write woke every listener in every tab. Computing the
    // history in memory collapses all of it into a single write.
    const entry: ToneEntry = { tone, at: Timestamp.now() };
    const snap = await ref.get();
    const data = snap.data();
    const previous = (data?.toneHistory as ToneEntry[] | undefined) || [];
    // Trimmed here rather than via arrayUnion + a follow-up write. Losing arrayUnion's
    // merge semantics is fine: the old code's trim already overwrote the array wholesale,
    // and tone updates for one conversation are serialised by the AI debounce.
    const history = [...previous, entry].slice(-10);

    const recent = history.slice(-NEGATIVE_STREAK_THRESHOLD);
    const allNegative =
      recent.length === NEGATIVE_STREAK_THRESHOLD &&
      recent.every((e) => NEGATIVE_TONES.includes(e.tone));

    const update: Record<string, unknown> = { lastEmotionalTone: tone, toneHistory: history };
    if (allNegative && data?.negativeStreakAlerted !== true) {
      update.negativeStreakAlerted = true;
    } else if (!allNegative && data?.negativeStreakAlerted === true) {
      update.negativeStreakAlerted = false;
    }
    await ref.update(update);

    if (allNegative && data?.negativeStreakAlerted !== true) {
      const name = clientName || data?.clientName || data?.clientPhone || 'عميل';
      await sendPushToUsers({
        userIds: [],
        title: '⚠️ عميل يحتاج تدخل بشري',
        body: `${name} ظاهر عليه إحباط/تردد في آخر ${NEGATIVE_STREAK_THRESHOLD} ردود — راجع المحادثة`,
        conversationId,
        event: 'whatsapp_escalation',
        includeAdmins: true,
      });
    }
    // The reset of negativeStreakAlerted when the mood improves is already folded into
    // the single update above — no second write.
  } catch (err) {
    console.error('[sentiment-tracker] failed', err);
  }
}
