import { addDoc, collection, Firestore, serverTimestamp } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import type { Notification } from './types';
import type { NotificationEvent } from './notification-prefs';

export interface CreateNotificationParams {
  firestore: Firestore;
  userId: string;
  title: string;
  message: string;
  body?: string;
  link?: string;
  type?: 'task' | 'system' | 'payment';
  taskId?: string;
  /** When provided, also sends an FCM push notification respecting user prefs */
  pushEvent?: NotificationEvent;
  /** When true, also pushes to all admins for this event */
  pushIncludeAdmins?: boolean;
}

async function sendPushFireAndForget(opts: { userIds: string[]; title: string; body: string; event: NotificationEvent; link?: string; includeAdmins?: boolean }) {
  try {
    const auth = getAuth();
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return;
    fetch('/api/notifications/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(opts),
    }).catch(() => {});
  } catch {
    /* non-fatal */
  }
}

/**
 * Create a notification in Firestore + optional FCM push
 */
export async function createNotification(params: CreateNotificationParams): Promise<void> {
  const { firestore, userId, title, message, body, link, type, taskId, pushEvent, pushIncludeAdmins } = params;

  try {
    // Build notification data, excluding undefined fields
    const notificationData: any = {
      userId,
      title,
      message,
      isRead: false,
      createdAt: serverTimestamp(),
      type: type || 'system',
    };

    // Only add optional fields if they have values
    if (body !== undefined) notificationData.body = body;
    if (link !== undefined) notificationData.link = link;
    if (taskId !== undefined) notificationData.taskId = taskId;

    await addDoc(collection(firestore, 'notifications'), notificationData);

    // Also send FCM push (fire-and-forget) if event type provided
    if (pushEvent) {
      sendPushFireAndForget({
        userIds: userId ? [userId] : [],
        includeAdmins: pushIncludeAdmins,
        title,
        body: body ? `${message} — ${body}` : message,
        event: pushEvent,
        link,
      });
    }
  } catch (error) {
    console.error('Error creating notification:', error);
    throw error;
  }
}

/**
 * Send notification to multiple users
 */
export async function createNotificationForMultipleUsers(
  params: Omit<CreateNotificationParams, 'userId'> & { userIds: string[] }
): Promise<void> {
  const { firestore, userIds, title, message, body, link, type, taskId, pushEvent, pushIncludeAdmins } = params;

  try {
    // First write the in-app notifications (without per-user push to avoid duplicates)
    await Promise.all(
      userIds.map((userId) =>
        createNotification({
          firestore,
          userId,
          title,
          message,
          body,
          link,
          type,
          taskId,
        })
      )
    );

    // Then send a single FCM push to all userIds + admins (fire-and-forget)
    if (pushEvent) {
      sendPushFireAndForget({
        userIds,
        includeAdmins: pushIncludeAdmins,
        title,
        body: body ? `${message} — ${body}` : message,
        event: pushEvent,
        link,
      });
    }
  } catch (error) {
    console.error('Error creating notifications for multiple users:', error);
    throw error;
  }
}

/**
 * Notify when a new task is created (designer + moderator + admins)
 */
export async function notifyTaskCreated(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  designerId: string,
  moderatorId: string
): Promise<void> {
  // Notify designer (assigned to them).
  //
  // `designerId` is now legitimately EMPTY for CV / portfolio tasks — the moderator
  // does those personally (owner decision, Aug 2026), so there is no designer to
  // notify. Guarded here rather than at the call site so every caller is covered:
  // an empty userId writes a notification document nobody can ever read, and it
  // would also fire the designer's WhatsApp alert below against no phone number.
  const hasDesigner = designerId.trim().length > 0;
  if (hasDesigner) {
    await createNotification({
      firestore,
      userId: designerId,
      title: 'مهمة جديدة تم تعيينها لك',
      message: `تم تعيين مهمة جديدة لك: ${clientName}`,
      body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
      link: `/dashboard/tasks/${taskId}`,
      type: 'task',
      taskId,
      pushEvent: 'task_assigned',
      pushIncludeAdmins: true,
    });
  }

  // Notify moderator (creator)
  await createNotification({
    firestore,
    userId: moderatorId,
    title: 'مهمة جديدة تم إنشاؤها',
    message: `تم إنشاء مهمة جديدة: ${clientName}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
    pushEvent: 'task_created',
  });

  // Requirement 1: also send the designer a WhatsApp alert with the full task
  // details + (تم الاستلام / رفض المهمة) buttons. The server route reads the task
  // doc and resolves the designer's phone. Fire-and-forget with the operator's ID
  // token (so no server secret reaches the browser); never blocks task creation.
  if (hasDesigner) {
    try {
      const idToken = await getAuth().currentUser?.getIdToken();
      if (idToken) {
        fetch('/api/whatsapp/task-assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
          body: JSON.stringify({ taskId }),
        }).catch(() => {});
      }
    } catch {
      /* non-fatal — in-app + FCM notifications above already fired */
    }
  }
}

/**
 * Notify when task status changes (designer + moderator + admins)
 */
export async function notifyTaskStatusChanged(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  newStatus: string,
  moderatorId: string,
  designerId: string
): Promise<void> {
  const statusText: Record<string, string> = {
    new: 'جديد',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'قيد المراجعة',
    done: 'مكتمل',
    cancelled: 'ملغي',
  };

  const userIds = [moderatorId, designerId].filter(Boolean);
  const isCompleted = newStatus === 'done';
  const pushEvent = isCompleted ? 'task_completed' : 'task_status_changed';
  const title = isCompleted ? '✅ تم إكمال مهمة' : 'تحديث حالة المهمة';

  await createNotificationForMultipleUsers({
    firestore,
    userIds,
    title,
    message: `تم تحديث حالة مهمة ${clientName} إلى: ${statusText[newStatus] || newStatus}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
    pushEvent,
    pushIncludeAdmins: true,
  });
}

/**
 * Notify when delivery files are uploaded
 */
export async function notifyDeliveryUploaded(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  moderatorId: string
): Promise<void> {
  await createNotification({
    firestore,
    userId: moderatorId,
    title: 'تم رفع ملفات التسليم',
    message: `تم رفع ملفات التسليم لمهمة: ${clientName}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}. يرجى المراجعة.`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
  });
}

/**
 * Notify when payment is updated
 */
export async function notifyPaymentUpdated(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  amount: number,
  moderatorId: string,
  designerId: string
): Promise<void> {
  const userIds = [moderatorId, designerId].filter(Boolean);

  await createNotificationForMultipleUsers({
    firestore,
    userIds,
    title: 'تحديث الدفع',
    message: `تم تحديث الدفع لمهمة ${clientName}: ${amount} جنيه`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'payment',
    taskId,
  });
}

/**
 * Notify when task is overdue
 */
export async function notifyTaskOverdue(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  designerId: string,
  moderatorId: string
): Promise<void> {
  const userIds = [moderatorId, designerId].filter(Boolean);

  await createNotificationForMultipleUsers({
    firestore,
    userIds,
    title: '⚠️ مهمة متأخرة',
    message: `مهمة ${clientName} متأخرة عن موعد التسليم`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}. يرجى المتابعة بشكل عاجل.`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
  });
}

/**
 * Notify when a comment is added to a task.
 *
 * Sends the assigned designer:
 *  1) the in-app bell notification (Firestore), and
 *  2) a WhatsApp alert carrying a direct link to the task + the commenter, the
 *     comment text, the time remaining, the client name and the task number
 *     (window-aware, with an FCM safety net) — handled server-side by
 *     /api/whatsapp/task-comment.
 */
export async function notifyCommentAdded(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  commenterName: string,
  recipientId: string,
  opts?: {
    commentText?: string;
    source?: 'client' | 'internal';
    attachmentCount?: number;
    /** Who the recipient is on the task — drives the WhatsApp routing. */
    recipientRole?: 'designer' | 'moderator';
    attachments?: { url: string; name?: string; type?: string }[];
  }
): Promise<void> {
  if (!recipientId) return;

  // (1) In-app bell notification for the recipient.
  await createNotification({
    firestore,
    userId: recipientId,
    title: opts?.source === 'client' ? 'تعليق جديد من العميل' : 'تعليق جديد على المهمة',
    message:
      opts?.source === 'client'
        ? `تعليق من العميل على مهمة ${clientName}`
        : `${commenterName} أضاف تعليق على مهمة ${clientName}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
  });

  // (2) WhatsApp alert (fire-and-forget with the commenter's ID token; the route
  // accepts operators AND the task's assigned designer). Includes the attachment
  // URLs so images can be forwarded into the chat. Never blocks the comment.
  try {
    const idToken = await getAuth().currentUser?.getIdToken();
    if (idToken) {
      fetch('/api/whatsapp/task-comment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          taskId,
          commentText: opts?.commentText || '',
          commenterName,
          source: opts?.source || 'internal',
          recipient: opts?.recipientRole || 'designer',
          attachmentCount: opts?.attachmentCount || 0,
          attachments: opts?.attachments || [],
        }),
      }).catch(() => {});
    }
  } catch {
    /* non-fatal — the in-app notification above already fired */
  }
}

/**
 * Notify when a task is transferred from one designer to another
 */
export async function notifyTaskTransferred(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  oldDesignerId: string,
  newDesignerId: string,
  oldDesignerName: string,
  newDesignerName: string,
  transferredBy: string
): Promise<void> {
  // Notify the old designer (task removed from them)
  if (oldDesignerId) {
    await createNotification({
      firestore,
      userId: oldDesignerId,
      title: 'تم تحويل مهمة من مهامك',
      message: `تم تحويل مهمة ${clientName} إلى المصمم ${newDesignerName}`,
      body: `رقم المهمة: #${taskDisplayId.slice(-8)}. تم التحويل بواسطة: ${transferredBy}`,
      link: `/dashboard/tasks/${taskId}`,
      type: 'task',
      taskId,
    });
  }

  // Notify the new designer (task assigned to them)
  if (newDesignerId) {
    await createNotification({
      firestore,
      userId: newDesignerId,
      title: 'تم تحويل مهمة إليك',
      message: `تم تحويل مهمة ${clientName} إليك من المصمم ${oldDesignerName}`,
      body: `رقم المهمة: #${taskDisplayId.slice(-8)}. محولة بواسطة: ${transferredBy}`,
      link: `/dashboard/tasks/${taskId}`,
      type: 'task',
      taskId,
    });
  }
}
