export type NotificationEvent =
  | 'whatsapp_message'
  | 'whatsapp_assignment'
  | 'whatsapp_escalation'
  | 'whatsapp_low_confidence'
  | 'whatsapp_classification'
  | 'task_created'
  | 'task_assigned'
  | 'task_status_changed'
  | 'task_completed'
  | 'task_overdue'
  | 'task_start_now'
  | 'task_transferred'
  | 'delivery_uploaded'
  | 'payment_updated'
  | 'sale_registered'
  | 'moderator_coverage_gap'
  | 'moderator_late'
  | 'moderator_adherence_low'
  | 'employee_absent'
  | 'admin_all';

export const EVENT_LABELS: Record<NotificationEvent, string> = {
  whatsapp_message: 'رسائل واتساب جديدة',
  whatsapp_assignment: 'تعيين محادثة جديدة',
  whatsapp_escalation: 'طلب تصعيد من AI',
  whatsapp_low_confidence: 'AI بثقة منخفضة',
  whatsapp_classification: 'تصنيف عميل (ساخن/عاجل)',
  task_created: 'إنشاء مهمة جديدة',
  task_assigned: 'تعيينك على مهمة',
  task_status_changed: 'تغيير حالة مهمة',
  task_completed: 'إكمال مهمة',
  task_overdue: 'مهمة متأخرة',
  task_start_now: 'ابدأ المهمة الآن',
  task_transferred: 'تحويل مهمة',
  delivery_uploaded: 'رفع ملفات تسليم',
  payment_updated: 'تحديث دفع',
  sale_registered: 'تسجيل بيع',
  moderator_coverage_gap: 'مفيش مودريتور online للشيفت',
  moderator_late: 'مودريتور متأخر',
  moderator_adherence_low: 'انضباط منخفض',
  employee_absent: 'غياب/تأخير موظف',
  admin_all: 'كل الأحداث (للأدمن فقط)',
};

export interface NotificationPrefs {
  pushEnabled: boolean;
  events: Partial<Record<NotificationEvent, boolean>>;
}

export function defaultPrefs(role?: string): NotificationPrefs {
  const allTrue: Partial<Record<NotificationEvent, boolean>> = {};
  for (const k of Object.keys(EVENT_LABELS) as NotificationEvent[]) {
    allTrue[k] = true;
  }
  if (role !== 'admin') {
    allTrue.admin_all = false;
  }
  return { pushEnabled: true, events: allTrue };
}

export function isEventEnabled(prefs: NotificationPrefs | null | undefined, event: NotificationEvent): boolean {
  if (!prefs) return true;
  if (prefs.pushEnabled === false) return false;
  if (prefs.events[event] === false) return false;
  return true;
}
