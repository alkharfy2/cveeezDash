import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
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

    const entry: ToneEntry = { tone, at: Timestamp.now() };
    await ref.update({
      lastEmotionalTone: tone,
      // Keep last 10 tones — array union doesn't slice, so we re-write below if too long
      toneHistory: FieldValue.arrayUnion(entry),
    });

    // Check streak — fetch fresh
    const snap = await ref.get();
    const data = snap.data();
    const history = (data?.toneHistory as ToneEntry[] | undefined) || [];

    // Trim history to last 10 (keep storage in check)
    if (history.length > 10) {
      const trimmed = history.slice(-10);
      await ref.update({ toneHistory: trimmed });
    }

    // Alert on negative streak
    const recent = history.slice(-NEGATIVE_STREAK_THRESHOLD);
    const allNegative =
      recent.length === NEGATIVE_STREAK_THRESHOLD &&
      recent.every((e) => NEGATIVE_TONES.includes(e.tone));

    if (allNegative && data?.negativeStreakAlerted !== true) {
      // Mark as alerted to avoid spam
      await ref.update({ negativeStreakAlerted: true });

      const name = clientName || data?.clientName || data?.clientPhone || 'عميل';
      await sendPushToUsers({
        userIds: [],
        title: '⚠️ عميل يحتاج تدخل بشري',
        body: `${name} ظاهر عليه إحباط/تردد في آخر ${NEGATIVE_STREAK_THRESHOLD} ردود — راجع المحادثة`,
        conversationId,
        event: 'whatsapp_escalation',
        includeAdmins: true,
      });
    } else if (!allNegative && data?.negativeStreakAlerted === true) {
      // Reset alert flag once mood improves
      await ref.update({ negativeStreakAlerted: false });
    }
  } catch (err) {
    console.error('[sentiment-tracker] failed', err);
  }
}
