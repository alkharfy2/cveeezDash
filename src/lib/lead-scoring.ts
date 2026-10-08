/**
 * Lead Scoring — calculates a 0-100 buying intent score per conversation.
 * Helps moderators prioritize high-intent prospects.
 */

import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

interface LeadScoreInput {
  conversationId: string;
}

const POSITIVE_SIGNALS: { keyword: string; points: number; reason: string }[] = [
  { keyword: 'سعر', points: 20, reason: 'سأل عن السعر' },
  { keyword: 'تكلفة', points: 20, reason: 'سأل عن التكلفة' },
  { keyword: 'كام', points: 18, reason: 'سؤال سعر مباشر' },
  { keyword: 'بكام', points: 18, reason: 'سؤال سعر مباشر' },
  { keyword: 'هبدأ', points: 30, reason: 'يريد البدء' },
  { keyword: 'هدفع', points: 30, reason: 'يريد الدفع' },
  { keyword: 'عاوز اشترك', points: 25, reason: 'يريد الاشتراك' },
  { keyword: 'ازاي ادفع', points: 25, reason: 'يستفسر عن الدفع' },
  { keyword: 'تمام', points: 5, reason: 'موافقة' },
  { keyword: 'ممتاز', points: 5, reason: 'تفاعل إيجابي' },
  { keyword: 'محتاج', points: 10, reason: 'احتياج صريح' },
  { keyword: 'عايز', points: 10, reason: 'رغبة صريحة' },
  { keyword: 'urgent', points: 15, reason: 'مستعجل' },
  { keyword: 'مستعجل', points: 15, reason: 'مستعجل' },
];

const NEGATIVE_SIGNALS: { keyword: string; points: number; reason: string }[] = [
  { keyword: 'هفكر', points: -10, reason: 'تردد' },
  { keyword: 'لاحقًا', points: -5, reason: 'تأجيل' },
  { keyword: 'مش دلوقتي', points: -8, reason: 'تأجيل' },
  { keyword: 'مش مهتم', points: -30, reason: 'عدم اهتمام' },
];

export interface LeadScore {
  score: number; // 0-100
  level: 'cold' | 'warm' | 'hot' | 'on_fire';
  signals: string[];
  inboundCount: number;
  hasVoiceNote: boolean;
  pricingInquiry: boolean;
}

export async function calculateLeadScore(input: LeadScoreInput): Promise<LeadScore | null> {
  if (getApps().length === 0) return null;
  try {
    const db = getFirestore();
    const msgsSnap = await db.collection('whatsapp_messages')
      .where('conversationId', '==', input.conversationId)
      .where('direction', '==', 'inbound')
      .orderBy('timestamp', 'desc')
      .limit(30)
      .get();

    if (msgsSnap.empty) {
      return { score: 0, level: 'cold', signals: [], inboundCount: 0, hasVoiceNote: false, pricingInquiry: false };
    }

    let score = 0;
    const signals: string[] = [];
    let hasVoiceNote = false;
    let pricingInquiry = false;

    msgsSnap.forEach((doc) => {
      const data = doc.data();
      const text = (data.content?.text as string | undefined)?.toLowerCase() || '';
      const type = data.type as string;

      if (type === 'audio') {
        hasVoiceNote = true;
        score += 5;
      }

      for (const sig of POSITIVE_SIGNALS) {
        if (text.includes(sig.keyword.toLowerCase())) {
          score += sig.points;
          if (!signals.includes(sig.reason)) signals.push(sig.reason);
          if (sig.keyword.includes('سعر') || sig.keyword.includes('كام') || sig.keyword.includes('تكلفة')) {
            pricingInquiry = true;
          }
        }
      }
      for (const sig of NEGATIVE_SIGNALS) {
        if (text.includes(sig.keyword.toLowerCase())) {
          score += sig.points;
          if (!signals.includes(sig.reason)) signals.push(sig.reason);
        }
      }
    });

    // Volume signal: 3+ messages = engaged
    const inboundCount = msgsSnap.size;
    if (inboundCount >= 3) score += 5;
    if (inboundCount >= 6) score += 5;
    if (inboundCount >= 10) score += 5;

    // Quick response signal: most messages within 5 minutes of each other
    const timestamps = msgsSnap.docs.map((d) => (d.data().timestamp as Timestamp | undefined)?.toMillis() || 0).filter(Boolean);
    if (timestamps.length >= 2) {
      const gaps = timestamps.slice(1).map((t, i) => Math.abs(timestamps[i] - t));
      const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      if (avgGap < 5 * 60 * 1000) score += 10; // engaged within 5 min
    }

    // Clamp 0-100
    score = Math.max(0, Math.min(100, score));
    let level: LeadScore['level'] = 'cold';
    if (score >= 80) level = 'on_fire';
    else if (score >= 60) level = 'hot';
    else if (score >= 30) level = 'warm';

    return { score, level, signals, inboundCount, hasVoiceNote, pricingInquiry };
  } catch (err) {
    console.warn('[lead-score] failed', err);
    return null;
  }
}

/**
 * Save the lead score to the conversation document for UI display.
 */
export async function persistLeadScore(conversationId: string, score: LeadScore): Promise<void> {
  if (getApps().length === 0) return;
  try {
    const db = getFirestore();
    await db.collection('whatsapp_conversations').doc(conversationId).update({
      leadScore: score.score,
      leadLevel: score.level,
      leadScoreUpdatedAt: Timestamp.now(),
    });
  } catch { /* non-fatal */ }
}
