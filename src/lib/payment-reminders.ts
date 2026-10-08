import { apiFetch } from '@/lib/api-client';
import { toDate } from '@/lib/date-utils';
import {
  collection,
  query,
  where,
  getDocs,
  Firestore,
  addDoc,
  serverTimestamp,
} from 'firebase/firestore';
import type { Task } from './types';
import { isActiveUser } from './users';

interface PaymentReminderTask {
  taskId: string;
  clientName: string;
  clientPhone: string;
  financialRemaining: number;
  daysOverdue: number;
  priority: 'low' | 'medium' | 'high';
}

/**
 * الحصول على جميع المهام ذات المدفوعات المتأخرة
 */
export async function getOverduePayments(
  firestore: Firestore
): Promise<PaymentReminderTask[]> {
  try {
    const settingsResponse = await apiFetch('/api/finance/receivables-cutoff');
    if (!settingsResponse.ok) throw new Error('تعذّر قراءة تاريخ قفلة المستحقات');
    const { writeOffBefore } = await settingsResponse.json();
    const cutoff = Date.parse(writeOffBefore);
    if (!Number.isFinite(cutoff)) throw new Error('تاريخ قفلة المستحقات غير صالح');
    const tasksRef = collection(firestore, 'tasks');

    // Get all tasks with partial or unpaid status
    const q = query(
      tasksRef,
      where('paymentStatus', 'in', ['unpaid', 'partial'])
    );

    const snapshot = await getDocs(q);
    const today = new Date();

    const overduePayments: PaymentReminderTask[] = [];

    snapshot.docs.forEach((doc) => {
      const task = { id: doc.id, ...doc.data() } as Task;

      // Calculate days since task creation
      const dateSrc = task.taskDate || task.createdAt;
      if (!dateSrc) return;
      const taskDate = toDate(dateSrc);
      if (taskDate.getTime() < cutoff) return;

      const diffTime = today.getTime() - taskDate.getTime();
      const daysOverdue = Math.floor(diffTime / (1000 * 60 * 60 * 24));

      // Only include tasks with overdue payments (more than 3 days old)
      if (daysOverdue > 3 && task.financialRemaining > 0) {
        let priority: 'low' | 'medium' | 'high' = 'low';

        // Set priority based on days overdue
        if (daysOverdue > 7) {
          priority = 'high';
        } else if (daysOverdue > 4) {
          priority = 'medium';
        }

        overduePayments.push({
          taskId: task.taskId,
          clientName: task.clientName,
          clientPhone: task.clientPhone,
          financialRemaining: task.financialRemaining,
          daysOverdue,
          priority,
        });
      }
    });

    // Sort by priority and days overdue
    overduePayments.sort((a, b) => {
      const priorityOrder = { high: 3, medium: 2, low: 1 };
      if (priorityOrder[a.priority] !== priorityOrder[b.priority]) {
        return priorityOrder[b.priority] - priorityOrder[a.priority];
      }
      return b.daysOverdue - a.daysOverdue;
    });

    return overduePayments;
  } catch (error) {
    console.error('Error getting overdue payments:', error);
    throw error;
  }
}

/**
 * إرسال تذكيرات الدفع للمشرفين والأدمن
 */
export async function sendPaymentReminders(
  firestore: Firestore
): Promise<number> {
  try {
    const overduePayments = await getOverduePayments(firestore);

    if (overduePayments.length === 0) {
      return 0;
    }

    // Get all admins and moderators to notify
    const usersRef = collection(firestore, 'users');
    const q = query(
      usersRef,
      where('role', 'in', ['admin', 'moderator'])
    );
    const usersSnapshot = await getDocs(q);

    const notificationsPromises: Promise<any>[] = [];

    // Create notifications for each admin/moderator (skip deactivated staff)
    usersSnapshot.docs.forEach((userDoc) => {
      if (!isActiveUser(userDoc.data() as { isActive?: boolean })) return;
      const userId = userDoc.data().uid;

      // Create a summary notification
      const message = `يوجد ${overduePayments.length} مهام بمدفوعات متأخرة تحتاج للمتابعة`;

      const highPriority = overduePayments.filter(
        (p) => p.priority === 'high'
      ).length;
      const mediumPriority = overduePayments.filter(
        (p) => p.priority === 'medium'
      ).length;

      let body = '';
      if (highPriority > 0) {
        body += `🔴 ${highPriority} عاجلة (أكثر من 7 أيام)\n`;
      }
      if (mediumPriority > 0) {
        body += `🟡 ${mediumPriority} متوسطة (أكثر من 4 أيام)`;
      }

      const notificationPromise = addDoc(collection(firestore, 'notifications'), {
        userId,
        title: '⏰ تذكير: مدفوعات متأخرة',
        message,
        body,
        isRead: false,
        type: 'payment',
        createdAt: serverTimestamp(),
      });

      notificationsPromises.push(notificationPromise);
    });

    await Promise.all(notificationsPromises);

    return overduePayments.length;
  } catch (error) {
    console.error('Error sending payment reminders:', error);
    throw error;
  }
}

/**
 * إنشاء رسالة WhatsApp لتذكير العميل بالدفع
 */
export function generatePaymentReminderMessage(
  clientName: string,
  remainingAmount: number,
  daysOverdue: number
): string {
  const greeting = getGreeting();

  return `${greeting} ${clientName} 👋

نأمل أن تكون بخير! 🌟

نود تذكيرك بالمبلغ المتبقي من خدمة السيرة الذاتية:

💰 المبلغ المتبقي: ${remainingAmount} جنيه
📅 مضى على الطلب: ${daysOverdue} يوم

يمكنك الدفع عبر:
• Instapay
• فودافون كاش
• تحويل بنكي

للاستفسار أو إتمام الدفع، يرجى التواصل معنا.

شكراً لتعاونك 🙏`;
}

/**
 * الحصول على التحية المناسبة حسب الوقت
 */
function getGreeting(): string {
  const hour = new Date().getHours();

  if (hour < 12) {
    return 'صباح الخير';
  } else if (hour < 18) {
    return 'مساء الخير';
  } else {
    return 'مساء الخير';
  }
}
