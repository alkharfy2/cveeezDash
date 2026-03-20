import { addDoc, collection, Firestore, serverTimestamp } from 'firebase/firestore';
import type { Notification } from './types';

export interface CreateNotificationParams {
  firestore: Firestore;
  userId: string;
  title: string;
  message: string;
  body?: string;
  link?: string;
  type?: 'task' | 'system' | 'payment';
  taskId?: string;
}

/**
 * Create a notification in Firestore
 */
export async function createNotification(params: CreateNotificationParams): Promise<void> {
  const { firestore, userId, title, message, body, link, type, taskId } = params;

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
  const { firestore, userIds, title, message, body, link, type, taskId } = params;

  try {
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
  } catch (error) {
    console.error('Error creating notifications for multiple users:', error);
    throw error;
  }
}

/**
 * Notify when a new task is created
 */
export async function notifyTaskCreated(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  designerId: string,
  moderatorId: string
): Promise<void> {
  // Notify designer
  await createNotification({
    firestore,
    userId: designerId,
    title: 'مهمة جديدة تم تعيينها لك',
    message: `تم تعيين مهمة جديدة لك: ${clientName}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
  });

  // Notify moderator
  await createNotification({
    firestore,
    userId: moderatorId,
    title: 'مهمة جديدة تم إنشاؤها',
    message: `تم إنشاء مهمة جديدة: ${clientName}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
  });
}

/**
 * Notify when task status changes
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

  await createNotificationForMultipleUsers({
    firestore,
    userIds,
    title: 'تحديث حالة المهمة',
    message: `تم تحديث حالة مهمة ${clientName} إلى: ${statusText[newStatus] || newStatus}`,
    body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
    link: `/dashboard/tasks/${taskId}`,
    type: 'task',
    taskId,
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
 * Notify when a comment is added to a task
 */
export async function notifyCommentAdded(
  firestore: Firestore,
  taskId: string,
  taskDisplayId: string,
  clientName: string,
  commenterName: string,
  designerId: string
): Promise<void> {
  // إرسال إشعار للمصمم المسؤول عن المهمة
  if (designerId) {
    await createNotification({
      firestore,
      userId: designerId,
      title: 'تعليق جديد على المهمة',
      message: `${commenterName} أضاف تعليق على مهمة ${clientName}`,
      body: `رقم المهمة: #${taskDisplayId.slice(-8)}`,
      link: `/dashboard/tasks/${taskId}`,
      type: 'task',
      taskId,
    });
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
