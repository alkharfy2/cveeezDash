import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import type { Activity } from './activity-logger';

/**
 * Server-side counterpart to logActivity (Admin SDK). Used by webhooks and
 * cron jobs that don't have a browser auth session.
 */
export async function logActivityAdmin(activity: Omit<Activity, 'id' | 'createdAt'>): Promise<string | null> {
  if (getApps().length === 0) return null;
  try {
    const db = getFirestore();
    const ref = await db.collection('activities').add({
      ...activity,
      createdAt: Timestamp.now(),
    });
    return ref.id;
  } catch (err) {
    console.error('[activity-logger-admin] error', err);
    return null;
  }
}

export const ModeratorActivityHelpersAdmin = {
  /**
   * AI replied to a conversation while a moderator had it open (= "observed").
   * Determined by reading `moderator_presence` for matching `activeConversationId`.
   */
  aiReplyObserved: (params: {
    moderatorUid: string;
    moderatorName: string;
    conversationId: string;
    customerName?: string;
  }) =>
    logActivityAdmin({
      type: 'ai_reply_observed',
      title: 'متابعة رد AI',
      description: `كان ${params.moderatorName} يتابع محادثة ${params.customerName || params.conversationId} وقت رد الذكاء`,
      userId: params.moderatorUid,
      userName: params.moderatorName,
      entityType: 'conversation',
      entityId: params.conversationId,
      entityName: params.customerName,
    }),
};
