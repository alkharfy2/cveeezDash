import {
  collection,
  query,
  where,
  orderBy,
  limit,
  getDocs,
  doc,
  updateDoc,
  Timestamp,
  Firestore,
  startAfter,
  DocumentData,
  QueryDocumentSnapshot,
} from 'firebase/firestore';
import type { SmsPayment, SmsPaymentsStats } from './types';

/**
 * جلب رسائل المدفوعات مع الفلترة
 */
export async function getSmsPayments(
  db: Firestore,
  options: {
    filter?: 'today' | 'week' | 'month' | 'all';
    matchedOnly?: boolean;
    unmatchedOnly?: boolean;
    limitCount?: number;
    lastDoc?: QueryDocumentSnapshot<DocumentData>;
  } = {}
): Promise<{ payments: SmsPayment[]; lastDoc: QueryDocumentSnapshot<DocumentData> | null }> {
  const {
    filter = 'all',
    matchedOnly = false,
    unmatchedOnly = false,
    limitCount = 50,
    lastDoc,
  } = options;

  // حساب تاريخ البداية حسب الفلتر
  let startDate: Date | null = null;
  const now = new Date();

  switch (filter) {
    case 'today':
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      break;
    case 'week':
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      break;
    case 'month':
      startDate = new Date(now.getFullYear(), now.getMonth(), 1);
      break;
  }

  // بناء الاستعلام
  let q = query(
    collection(db, 'sms_payments'),
    orderBy('receivedAt', 'desc')
  );

  // إضافة فلتر التاريخ
  if (startDate) {
    q = query(q, where('receivedAt', '>=', Timestamp.fromDate(startDate)));
  }

  // إضافة فلتر المطابقة
  if (matchedOnly) {
    q = query(q, where('isMatched', '==', true));
  } else if (unmatchedOnly) {
    q = query(q, where('isMatched', '==', false));
  }

  // إضافة pagination
  if (lastDoc) {
    q = query(q, startAfter(lastDoc));
  }

  // إضافة الحد
  q = query(q, limit(limitCount));

  const snapshot = await getDocs(q);
  const payments: SmsPayment[] = snapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data(),
  } as SmsPayment));

  const newLastDoc = snapshot.docs.length > 0 
    ? snapshot.docs[snapshot.docs.length - 1] 
    : null;

  return { payments, lastDoc: newLastDoc };
}

/**
 * جلب إحصائيات رسائل المدفوعات
 */
export async function getSmsPaymentsStats(db: Firestore): Promise<SmsPaymentsStats> {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // جلب كل الرسائل (لحساب الإحصائيات)
  const allQuery = query(
    collection(db, 'sms_payments'),
    orderBy('receivedAt', 'desc'),
    limit(1000) // حد أقصى للأداء
  );

  const snapshot = await getDocs(allQuery);
  
  let totalMessages = 0;
  let totalAmount = 0;
  let matchedCount = 0;
  let unmatchedCount = 0;
  let todayMessages = 0;
  let todayAmount = 0;

  snapshot.docs.forEach(doc => {
    const data = doc.data();
    totalMessages++;
    
    if (data.extractedAmount) {
      totalAmount += data.extractedAmount;
    }
    
    if (data.isMatched) {
      matchedCount++;
    } else {
      unmatchedCount++;
    }

    // التحقق من رسائل اليوم
    const receivedAt = data.receivedAt?.toDate?.();
    if (receivedAt && receivedAt >= todayStart) {
      todayMessages++;
      if (data.extractedAmount) {
        todayAmount += data.extractedAmount;
      }
    }
  });

  return {
    totalMessages,
    totalAmount,
    matchedCount,
    unmatchedCount,
    todayMessages,
    todayAmount,
  };
}

/**
 * تحديث حالة المطابقة لرسالة
 */
export async function updateSmsPaymentMatch(
  db: Firestore,
  paymentId: string,
  taskId: string
): Promise<void> {
  const paymentRef = doc(db, 'sms_payments', paymentId);
  await updateDoc(paymentRef, {
    isMatched: true,
    matchedTaskId: taskId,
    matchedAt: Timestamp.now(),
  });
}

/**
 * إلغاء المطابقة لرسالة
 */
export async function unmatchSmsPayment(
  db: Firestore,
  paymentId: string
): Promise<void> {
  const paymentRef = doc(db, 'sms_payments', paymentId);
  await updateDoc(paymentRef, {
    isMatched: false,
    matchedTaskId: null,
    matchedAt: null,
  });
}

/**
 * إضافة ملاحظة لرسالة
 */
export async function addNoteToSmsPayment(
  db: Firestore,
  paymentId: string,
  note: string
): Promise<void> {
  const paymentRef = doc(db, 'sms_payments', paymentId);
  await updateDoc(paymentRef, {
    notes: note,
  });
}

/**
 * البحث عن رسائل بمبلغ معين
 */
export async function findSmsPaymentsByAmount(
  db: Firestore,
  amount: number,
  tolerance: number = 0
): Promise<SmsPayment[]> {
  const minAmount = amount - tolerance;
  const maxAmount = amount + tolerance;

  const q = query(
    collection(db, 'sms_payments'),
    where('extractedAmount', '>=', minAmount),
    where('extractedAmount', '<=', maxAmount),
    where('isMatched', '==', false),
    orderBy('extractedAmount'),
    orderBy('receivedAt', 'desc'),
    limit(20)
  );

  const snapshot = await getDocs(q);
  return snapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data(),
  } as SmsPayment));
}

/**
 * تنسيق المبلغ بالعملة
 */
export function formatSmsAmount(amount: number | null, currency: string = 'EGP'): string {
  if (amount === null) return 'غير محدد';
  return new Intl.NumberFormat('ar-EG', {
    style: 'currency',
    currency: currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * تنسيق التاريخ
 */
export function formatSmsDate(timestamp: any): string {
  if (!timestamp) return 'غير محدد';
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return date.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * تنسيق الوقت النسبي
 */
export function formatRelativeTime(timestamp: any): string {
  if (!timestamp) return '';
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / (1000 * 60));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffMins < 1) return 'الآن';
  if (diffMins < 60) return `منذ ${diffMins} دقيقة`;
  if (diffHours < 24) return `منذ ${diffHours} ساعة`;
  if (diffDays < 7) return `منذ ${diffDays} يوم`;
  
  return formatSmsDate(timestamp);
}
