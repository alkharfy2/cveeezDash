'use client';

import { useCallback } from 'react';
import { useUser } from '@/firebase';
import { logActivity, ActivityType } from '@/lib/activity-logger';

export function useActivityLogger() {
  const { user } = useUser();

  const log = useCallback(async (
    type: ActivityType,
    title: string,
    description: string,
    options?: {
      entityType?: 'task' | 'client' | 'user' | 'payment' | 'goal' | 'reward';
      entityId?: string;
      entityName?: string;
      metadata?: Record<string, any>;
    }
  ) => {
    if (!user) return null;

    return logActivity({
      type,
      title,
      description,
      userId: user.id || '',
      userName: user.name || user.email || 'مستخدم',
      userRole: user.role,
      ...options,
    });
  }, [user]);

  // Pre-defined activity loggers
  const logTaskCreated = useCallback((taskId: string, clientName: string) => {
    return log('task_created', 'مهمة جديدة', `أنشأ ${user?.name} مهمة جديدة للعميل "${clientName}"`, {
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
    });
  }, [log, user]);

  const logTaskStatusChanged = useCallback((
    taskId: string, 
    clientName: string, 
    oldStatus: string, 
    newStatus: string
  ) => {
    const statusLabels: Record<string, string> = {
      new: 'جديد',
      in_progress: 'قيد التنفيذ',
      submitted: 'تم التسليم',
      to_review: 'قيد المراجعة',
      done: 'مكتمل',
      cancelled: 'ملغي',
    };

    return log('task_status_changed', 'تغيير حالة', 
      `غيّر ${user?.name} حالة مهمة "${clientName}" من "${statusLabels[oldStatus] || oldStatus}" إلى "${statusLabels[newStatus] || newStatus}"`, {
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
      metadata: { oldStatus, newStatus },
    });
  }, [log, user]);

  const logTaskAssigned = useCallback((taskId: string, clientName: string, designerName: string) => {
    return log('task_assigned', 'تعيين مهمة', 
      `عيّن ${user?.name} مهمة "${clientName}" للمصمم "${designerName}"`, {
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
      metadata: { designerName },
    });
  }, [log, user]);

  const logTaskCompleted = useCallback((taskId: string, clientName: string) => {
    return log('task_completed', 'إكمال مهمة', `أكمل ${user?.name} مهمة "${clientName}"`, {
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
    });
  }, [log, user]);

  const logPaymentReceived = useCallback((taskId: string, clientName: string, amount: number) => {
    return log('payment_received', 'استلام دفعة', 
      `سجّل ${user?.name} دفعة ${amount.toLocaleString('ar-EG')} ج.م للعميل "${clientName}"`, {
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
      metadata: { amount },
    });
  }, [log, user]);

  const logCommentAdded = useCallback((taskId: string, clientName: string) => {
    return log('comment_added', 'تعليق جديد', `أضاف ${user?.name} تعليقاً على مهمة "${clientName}"`, {
      entityType: 'task',
      entityId: taskId,
      entityName: clientName,
    });
  }, [log, user]);

  const logBulkAction = useCallback((action: string, count: number) => {
    return log('bulk_action', 'إجراء جماعي', `نفّذ ${user?.name} "${action}" على ${count} عنصر`, {
      metadata: { action, count },
    });
  }, [log, user]);

  const logGoalCreated = useCallback((goalId: string, goalTitle: string) => {
    return log('goal_created', 'هدف جديد', `أنشأ ${user?.name} هدف "${goalTitle}"`, {
      entityType: 'goal',
      entityId: goalId,
      entityName: goalTitle,
    });
  }, [log, user]);

  const logGoalCompleted = useCallback((goalId: string, goalTitle: string) => {
    return log('goal_completed', 'إكمال هدف', `أكمل ${user?.name} هدف "${goalTitle}"`, {
      entityType: 'goal',
      entityId: goalId,
      entityName: goalTitle,
    });
  }, [log, user]);

  return {
    log,
    logTaskCreated,
    logTaskStatusChanged,
    logTaskAssigned,
    logTaskCompleted,
    logPaymentReceived,
    logCommentAdded,
    logBulkAction,
    logGoalCreated,
    logGoalCompleted,
  };
}
