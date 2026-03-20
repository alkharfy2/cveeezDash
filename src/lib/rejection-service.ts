import {
  collection,
  addDoc,
  getDocs,
  query,
  where,
  orderBy,
  serverTimestamp,
  doc,
  updateDoc,
  increment,
  Firestore,
  Timestamp,
  limit,
} from 'firebase/firestore';
import type { Rejection, RejectionCategory, TaskStatus } from './types';
import { createNotification } from './notifications';

// فئات الرفض مع التسميات
export const REJECTION_CATEGORIES: Record<RejectionCategory, { label: string; icon: string }> = {
  data_error: { label: 'خطأ في البيانات', icon: '📋' },
  design_issue: { label: 'مشكلة في التصميم', icon: '🎨' },
  ats_fail: { label: 'عدم توافق ATS', icon: '🤖' },
  client_request: { label: 'طلب العميل', icon: '👤' },
  quality: { label: 'جودة غير مقبولة', icon: '⚠️' },
  other: { label: 'سبب آخر', icon: '📝' },
};

// إنشاء سجل رفض جديد
export async function createRejection(
  firestore: Firestore,
  data: {
    taskId: string;
    taskDisplayId: string;
    clientName: string;
    designerId: string;
    designerName: string;
    rejectedBy: string;
    rejectedByName: string;
    category: RejectionCategory;
    reason: string;
    notes?: string;
    previousStatus: TaskStatus;
    newStatus: 'revision' | 'rejected';
  }
): Promise<string> {
  // 1. Create rejection record
  const rejectionRef = await addDoc(collection(firestore, 'rejections'), {
    ...data,
    createdAt: serverTimestamp(),
  });

  // 2. Increment rejectionCount in task
  await updateDoc(doc(firestore, 'tasks', data.taskId), {
    rejectionCount: increment(1),
    updatedAt: serverTimestamp(),
  });

  // 3. Notify designer about rejection
  await createNotification({
    firestore,
    userId: data.designerId,
    title: data.newStatus === 'rejected' ? '❌ تاسك مرفوض' : '🔄 تاسك يحتاج تعديل',
    message: `التاسك ${data.taskDisplayId} (${data.clientName}): ${REJECTION_CATEGORIES[data.category].label} — ${data.reason}`,
    type: 'task',
    taskId: data.taskId,
    link: `/dashboard/tasks/${data.taskId}`,
  });

  return rejectionRef.id;
}

// جلب سجلات الرفض لتاسك معين
export async function getRejectionsByTask(
  firestore: Firestore,
  taskId: string
): Promise<Rejection[]> {
  const q = query(
    collection(firestore, 'rejections'),
    where('taskId', '==', taskId),
    orderBy('createdAt', 'desc')
  );
  const snapshot = await getDocs(q);
  return snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Rejection));
}

// جلب سجلات الرفض لمصمم معين
export async function getRejectionsByDesigner(
  firestore: Firestore,
  designerId: string,
  limitCount = 50
): Promise<Rejection[]> {
  const q = query(
    collection(firestore, 'rejections'),
    where('designerId', '==', designerId),
    orderBy('createdAt', 'desc'),
    limit(limitCount)
  );
  const snapshot = await getDocs(q);
  return snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Rejection));
}

// جلب كل سجلات الرفض (للتقارير)
export async function getAllRejections(
  firestore: Firestore,
  limitCount = 200
): Promise<Rejection[]> {
  const q = query(
    collection(firestore, 'rejections'),
    orderBy('createdAt', 'desc'),
    limit(limitCount)
  );
  const snapshot = await getDocs(q);
  return snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Rejection));
}

// حساب إحصائيات الرفض لمصمم
export function calculateDesignerRejectionStats(rejections: Rejection[]) {
  const byCategory: Record<string, number> = {};
  for (const r of rejections) {
    byCategory[r.category] = (byCategory[r.category] || 0) + 1;
  }

  const total = rejections.length;
  const topCategory = Object.entries(byCategory).sort(([, a], [, b]) => b - a)[0];

  return {
    total,
    byCategory,
    topCategory: topCategory ? { category: topCategory[0] as RejectionCategory, count: topCategory[1] } : null,
  };
}
