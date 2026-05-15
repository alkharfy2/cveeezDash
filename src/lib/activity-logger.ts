import { getFirestore } from 'firebase/firestore';
import { getApps, getApp, initializeApp } from 'firebase/app';
import { collection, addDoc, Timestamp, query, where, orderBy, limit, getDocs } from 'firebase/firestore';

// Get Firestore instance
const getDb = () => {
  const app = getApps().length ? getApp() : initializeApp({
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  });
  return getFirestore(app);
};

// Activity Types
export type ActivityType =
  | 'task_created'
  | 'task_updated'
  | 'task_status_changed'
  | 'task_assigned'
  | 'task_completed'
  | 'task_deleted'
  | 'client_created'
  | 'client_updated'
  | 'payment_received'
  | 'payment_updated'
  | 'user_login'
  | 'user_logout'
  | 'file_uploaded'
  | 'comment_added'
  | 'notification_sent'
  | 'bulk_action'
  | 'goal_created'
  | 'goal_completed'
  | 'reward_claimed'
  // Moderator engagement events
  | 'conversation_opened'
  | 'moderator_reply_sent'
  | 'ai_reply_observed'
  | 'ai_reply_intervened';

export interface Activity {
  id?: string;
  type: ActivityType;
  title: string;
  description: string;
  userId: string;
  userName: string;
  userRole?: string;
  entityType?: 'task' | 'client' | 'user' | 'payment' | 'goal' | 'reward' | 'conversation';
  entityId?: string;
  entityName?: string;
  metadata?: Record<string, any>;
  createdAt: any;
}

// Activity type metadata
export const ACTIVITY_METADATA: Record<ActivityType, { 
  icon: string; 
  color: string; 
  label: string;
}> = {
  task_created: { icon: '📝', color: 'bg-blue-100 text-blue-800', label: 'إنشاء مهمة' },
  task_updated: { icon: '✏️', color: 'bg-yellow-100 text-yellow-800', label: 'تحديث مهمة' },
  task_status_changed: { icon: '🔄', color: 'bg-purple-100 text-purple-800', label: 'تغيير حالة' },
  task_assigned: { icon: '👤', color: 'bg-indigo-100 text-indigo-800', label: 'تعيين مهمة' },
  task_completed: { icon: '✅', color: 'bg-green-100 text-green-800', label: 'إكمال مهمة' },
  task_deleted: { icon: '🗑️', color: 'bg-red-100 text-red-800', label: 'حذف مهمة' },
  client_created: { icon: '👥', color: 'bg-cyan-100 text-cyan-800', label: 'إضافة عميل' },
  client_updated: { icon: '📋', color: 'bg-teal-100 text-teal-800', label: 'تحديث عميل' },
  payment_received: { icon: '💰', color: 'bg-emerald-100 text-emerald-800', label: 'استلام دفعة' },
  payment_updated: { icon: '💵', color: 'bg-lime-100 text-lime-800', label: 'تحديث دفعة' },
  user_login: { icon: '🔓', color: 'bg-sky-100 text-sky-800', label: 'تسجيل دخول' },
  user_logout: { icon: '🔒', color: 'bg-slate-100 text-slate-800', label: 'تسجيل خروج' },
  file_uploaded: { icon: '📎', color: 'bg-orange-100 text-orange-800', label: 'رفع ملف' },
  comment_added: { icon: '💬', color: 'bg-pink-100 text-pink-800', label: 'إضافة تعليق' },
  notification_sent: { icon: '🔔', color: 'bg-amber-100 text-amber-800', label: 'إرسال إشعار' },
  bulk_action: { icon: '⚡', color: 'bg-violet-100 text-violet-800', label: 'إجراء جماعي' },
  goal_created: { icon: '🎯', color: 'bg-rose-100 text-rose-800', label: 'إنشاء هدف' },
  goal_completed: { icon: '🏆', color: 'bg-yellow-100 text-yellow-800', label: 'إكمال هدف' },
  reward_claimed: { icon: '🎁', color: 'bg-fuchsia-100 text-fuchsia-800', label: 'استلام مكافأة' },
  conversation_opened: { icon: '💬', color: 'bg-blue-100 text-blue-800', label: 'فتح محادثة' },
  moderator_reply_sent: { icon: '📨', color: 'bg-green-100 text-green-800', label: 'إرسال رد' },
  ai_reply_observed: { icon: '👁️', color: 'bg-purple-100 text-purple-800', label: 'متابعة رد AI' },
  ai_reply_intervened: { icon: '🤝', color: 'bg-amber-100 text-amber-800', label: 'تدخل في محادثة AI' },
};

// Log an activity
export async function logActivity(activity: Omit<Activity, 'id' | 'createdAt'>): Promise<string | null> {
  try {
    const db = getDb();
    const docRef = await addDoc(collection(db, 'activities'), {
      ...activity,
      createdAt: Timestamp.now(),
    });
    return docRef.id;
  } catch (error) {
    console.error('Error logging activity:', error);
    return null;
  }
}

// Get recent activities
export async function getRecentActivities(limitCount: number = 50): Promise<Activity[]> {
  try {
    const db = getDb();
    const q = query(
      collection(db, 'activities'),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Activity));
  } catch (error) {
    console.error('Error fetching activities:', error);
    return [];
  }
}

// Get activities by user
export async function getUserActivities(userId: string, limitCount: number = 20): Promise<Activity[]> {
  try {
    const db = getDb();
    const q = query(
      collection(db, 'activities'),
      where('userId', '==', userId),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Activity));
  } catch (error) {
    console.error('Error fetching user activities:', error);
    return [];
  }
}

// Get activities by entity
export async function getEntityActivities(
  entityType: string, 
  entityId: string, 
  limitCount: number = 20
): Promise<Activity[]> {
  try {
    const db = getDb();
    const q = query(
      collection(db, 'activities'),
      where('entityType', '==', entityType),
      where('entityId', '==', entityId),
      orderBy('createdAt', 'desc'),
      limit(limitCount)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Activity));
  } catch (error) {
    console.error('Error fetching entity activities:', error);
    return [];
  }
}

// Helper functions for common activities
export const ActivityHelpers = {
  taskCreated: (userId: string, userName: string, taskId: string, clientName: string) => 
    logActivity({
      type: 'task_created',
      title: 'مهمة جديدة',
      description: `أنشأ ${userName} مهمة جديدة للعميل "${clientName}"`,
      userId,
      userName,
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
    }),

  taskStatusChanged: (userId: string, userName: string, taskId: string, clientName: string, oldStatus: string, newStatus: string) =>
    logActivity({
      type: 'task_status_changed',
      title: 'تغيير حالة المهمة',
      description: `غيّر ${userName} حالة مهمة "${clientName}" من "${oldStatus}" إلى "${newStatus}"`,
      userId,
      userName,
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
      metadata: { oldStatus, newStatus },
    }),

  taskAssigned: (userId: string, userName: string, taskId: string, clientName: string, designerName: string) =>
    logActivity({
      type: 'task_assigned',
      title: 'تعيين مهمة',
      description: `عيّن ${userName} مهمة "${clientName}" للمصمم "${designerName}"`,
      userId,
      userName,
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
      metadata: { designerName },
    }),

  taskCompleted: (userId: string, userName: string, taskId: string, clientName: string) =>
    logActivity({
      type: 'task_completed',
      title: 'إكمال مهمة',
      description: `أكمل ${userName} مهمة "${clientName}"`,
      userId,
      userName,
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
    }),

  paymentReceived: (userId: string, userName: string, taskId: string, clientName: string, amount: number) =>
    logActivity({
      type: 'payment_received',
      title: 'استلام دفعة',
      description: `سجّل ${userName} دفعة ${amount} ج.م للعميل "${clientName}"`,
      userId,
      userName,
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
      metadata: { amount },
    }),

  bulkAction: (userId: string, userName: string, action: string, count: number) =>
    logActivity({
      type: 'bulk_action',
      title: 'إجراء جماعي',
      description: `نفّذ ${userName} "${action}" على ${count} عنصر`,
      userId,
      userName,
      metadata: { action, count },
    }),

  commentAdded: (userId: string, userName: string, taskId: string, clientName: string) =>
    logActivity({
      type: 'comment_added',
      title: 'تعليق جديد',
      description: `أضاف ${userName} تعليقاً على مهمة "${clientName}"`,
      userId,
      userName,
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
    }),
};

// Helpers for moderator engagement events (Phase 2 attendance tracking).
// Stored in the same `activities` collection — queryable by entityType='conversation'.
export const ModeratorActivityHelpers = {
  conversationOpened: (userId: string, userName: string, conversationId: string, customerName?: string) =>
    logActivity({
      type: 'conversation_opened',
      title: 'فتح محادثة',
      description: `فتح ${userName} محادثة ${customerName || conversationId}`,
      userId,
      userName,
      entityType: 'conversation',
      entityId: conversationId,
      entityName: customerName,
    }),

  replySent: (userId: string, userName: string, conversationId: string, customerName: string | undefined, opts?: { responseTimeSec?: number; messageType?: string }) =>
    logActivity({
      type: 'moderator_reply_sent',
      title: 'إرسال رد',
      description: `رد ${userName} على ${customerName || conversationId}`,
      userId,
      userName,
      entityType: 'conversation',
      entityId: conversationId,
      entityName: customerName,
      metadata: opts ? { responseTimeSec: opts.responseTimeSec, messageType: opts.messageType } : undefined,
    }),
};
