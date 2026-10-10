/**
 * خدمة مطابقة رسائل SMS مع المهام
 * تتضمن: البحث عن رسائل مطابقة، ربط الرسائل بالمهام، إلغاء الربط (للأدمن فقط)
 */

import {
  collection,
  query,
  where,
  orderBy,
  getDocs,
  Timestamp,
  Firestore,
  limit,
} from 'firebase/firestore';
import type { SmsPayment } from './types';
import { apiFetch } from './api-client';

/**
 * جلب رسائل الدفع المتاحة (غير مطابقة) خلال الـ 48 ساعة الأخيرة
 */
export async function getAvailableSmsPayments(
  db: Firestore,
  hoursBack: number = 48
): Promise<SmsPayment[]> {
  const cutoffTime = new Date(Date.now() - hoursBack * 60 * 60 * 1000);
  
  const q = query(
    collection(db, 'sms_payments'),
    where('isMatched', '==', false),
    where('receivedAt', '>=', Timestamp.fromDate(cutoffTime)),
    orderBy('receivedAt', 'desc'),
    limit(100)
  );

  const snapshot = await getDocs(q);
  return snapshot.docs
    // ملغية من المدير: محفوظة كدليل بس عمرها ما تتربط بمهمة.
    .filter(doc => doc.data().voided !== true)
    .map(doc => ({
      id: doc.id,
      ...doc.data(),
    } as SmsPayment));
}

/**
 * نتيجة المطابقة
 */
export interface MatchResult {
  payment: SmsPayment;
  matchType: 'exact_amount_and_name' | 'exact_amount' | 'close_amount_and_name' | 'close_amount';
  confidence: number; // 0-100
  matchDetails: string;
}

/**
 * تطبيع النص للمقارنة (إزالة التشكيل والمسافات الزائدة)
 */
function normalizeText(text: string): string {
  if (!text) return '';
  return text
    .replace(/[\u064B-\u065F]/g, '') // إزالة التشكيل
    .replace(/\s+/g, ' ') // توحيد المسافات
    .trim()
    .toLowerCase();
}

/**
 * حساب نسبة التشابه بين نصين (Levenshtein-based)
 */
function calculateSimilarity(str1: string, str2: string): number {
  const s1 = normalizeText(str1);
  const s2 = normalizeText(str2);
  
  if (s1 === s2) return 100;
  if (!s1 || !s2) return 0;
  
  // تحقق من احتواء أحدهما على الآخر
  if (s1.includes(s2) || s2.includes(s1)) {
    const shorter = s1.length < s2.length ? s1 : s2;
    const longer = s1.length < s2.length ? s2 : s1;
    return Math.round((shorter.length / longer.length) * 100);
  }
  
  // تقسيم إلى كلمات ومقارنة
  const words1 = s1.split(' ');
  const words2 = s2.split(' ');
  let matchingWords = 0;
  
  for (const w1 of words1) {
    if (words2.some(w2 => w1 === w2 || w1.includes(w2) || w2.includes(w1))) {
      matchingWords++;
    }
  }
  
  const maxWords = Math.max(words1.length, words2.length);
  return Math.round((matchingWords / maxWords) * 100);
}

/**
 * البحث عن رسائل دفع مطابقة بناءً على المبلغ والاسم والتاريخ
 */
export async function findMatchingPayments(
  db: Firestore,
  options: {
    amount?: number;
    clientName?: string;
    extractedText?: string; // النص المستخرج من سكرين شوت
    tolerance?: number; // نسبة التسامح في المبلغ (default 5%)
    hoursBack?: number;
  }
): Promise<MatchResult[]> {
  const {
    amount,
    clientName,
    extractedText,
    tolerance = 5,
    hoursBack = 48,
  } = options;

  // جلب الرسائل المتاحة
  const availablePayments = await getAvailableSmsPayments(db, hoursBack);
  
  if (availablePayments.length === 0) {
    return [];
  }

  const results: MatchResult[] = [];

  for (const payment of availablePayments) {
    let matchType: MatchResult['matchType'] | null = null;
    let confidence = 0;
    const matchDetails: string[] = [];

    // 1. مقارنة المبلغ
    let amountMatch = false;
    let amountExact = false;
    if (amount && payment.extractedAmount) {
      const diff = Math.abs(payment.extractedAmount - amount);
      const percentDiff = (diff / amount) * 100;
      
      if (diff === 0) {
        amountExact = true;
        amountMatch = true;
        confidence += 50;
        matchDetails.push(`المبلغ متطابق تماماً: ${amount} جنيه`);
      } else if (percentDiff <= tolerance) {
        amountMatch = true;
        confidence += 30;
        matchDetails.push(`المبلغ قريب: ${payment.extractedAmount} vs ${amount} (فرق ${diff} جنيه)`);
      }
    }

    // 2. مقارنة الاسم
    let nameMatch = false;
    let nameSimilarity = 0;
    
    if (clientName && payment.senderName) {
      nameSimilarity = calculateSimilarity(clientName, payment.senderName);
      if (nameSimilarity >= 70) {
        nameMatch = true;
        confidence += Math.round(nameSimilarity * 0.4); // max 40
        matchDetails.push(`الاسم متشابه (${nameSimilarity}%): "${payment.senderName}" vs "${clientName}"`);
      }
    }
    
    // محاولة البحث عن الاسم في نص الرسالة إذا لم يكن senderName متوفر
    if (!nameMatch && clientName && payment.message) {
      const messageNorm = normalizeText(payment.message);
      const clientNameNorm = normalizeText(clientName);
      const clientNameParts = clientNameNorm.split(' ');
      
      // تحقق إذا كانت أجزاء من الاسم موجودة في الرسالة
      let partsFound = 0;
      for (const part of clientNameParts) {
        if (part.length > 2 && messageNorm.includes(part)) {
          partsFound++;
        }
      }
      
      if (partsFound >= 2 || (clientNameParts.length === 1 && partsFound === 1)) {
        nameMatch = true;
        nameSimilarity = Math.round((partsFound / clientNameParts.length) * 100);
        confidence += Math.round(nameSimilarity * 0.3);
        matchDetails.push(`الاسم موجود في الرسالة (${nameSimilarity}%)`);
      }
    }

    // 3. مقارنة مع النص المستخرج من السكرين شوت
    if (extractedText && payment.message) {
      const textSimilarity = calculateSimilarity(extractedText, payment.message);
      if (textSimilarity >= 50) {
        confidence += Math.round(textSimilarity * 0.1); // max 10 bonus
        matchDetails.push(`تشابه مع السكرين شوت: ${textSimilarity}%`);
      }
    }

    // 4. تحديد نوع المطابقة
    if (amountExact && nameMatch) {
      matchType = 'exact_amount_and_name';
    } else if (amountExact) {
      matchType = 'exact_amount';
    } else if (amountMatch && nameMatch) {
      matchType = 'close_amount_and_name';
    } else if (amountMatch) {
      matchType = 'close_amount';
    }

    // إضافة للنتائج إذا كان هناك تطابق
    if (matchType && confidence >= 30) {
      results.push({
        payment,
        matchType,
        confidence: Math.min(confidence, 100),
        matchDetails: matchDetails.join(' | '),
      });
    }
  }

  // ترتيب حسب الثقة
  results.sort((a, b) => b.confidence - a.confidence);

  return results;
}

/**
 * ربط رسالة دفع بمهمة (عبر السيرفر — يضمن التفرّد ذرّيًا)
 *
 * يكتب على sms_payments من خلال Admin SDK داخل transaction، فبيشتغل للمودريتور
 * (اللي مايقدرش يكتب على المجموعة من الـ client) وبيمنع ربط نفس الرسالة بمهمتين.
 * بيرمي Error('PAYMENT_ALREADY_LINKED') لو الرسالة مربوطة بمهمة تانية.
 */
export async function linkSmsPaymentToTask(
  paymentId: string,
  taskId: string,
  clientName: string,
  fromScreenshot: boolean = false
): Promise<void> {
  const res = await apiFetch('/api/tasks/link-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentId, taskId, clientName, fromScreenshot }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || 'LINK_FAILED');
  }
}

/**
 * مبلغ رسالة SMS المختارة كـ«دفعة ثانية» — صفر لو مفيش اختيار أو المبلغ ما اتقرأش
 * من الرسالة (ساعتها ما بنسجّلش فلوس بالتخمين؛ المودريتور يسجّلها يدوي).
 */
export function sms2PaymentAmount(payments: SmsPayment[], selectedId: string | null | undefined): number {
  if (!selectedId) return 0;
  const p = payments.find(x => x.id === selectedId);
  return p?.extractedAmount && p.extractedAmount > 0 ? p.extractedAmount : 0;
}

/**
 * هل مبلغ الرسالة «بيطابق» المبلغ المتوقع؟ نفس تسامح فورم إنشاء المهمة:
 * فرق ≤ 5 جنيه (رسوم تحويل) أو ≤ 2% من المتوقع.
 */
export function smsAmountMatches(smsAmount: number, expected: number): boolean {
  const diff = Math.abs(smsAmount - expected);
  return diff <= 5 || diff <= expected * 0.02;
}

/**
 * تسجيل مبلغ رسالة SMS (الدفعة الثانية) كدفعة فعلية على المهمة.
 * بيمرّ على /api/tasks/add-payment لأن الحقول المالية مقفولة على الكلاينت لغير
 * الأدمن (firestore.rules) — السيرفر بيقصّ المبلغ على المتبقي وبيعيد حساب paymentStatus.
 */
export async function recordSmsPaymentAmount(taskId: string, amount: number): Promise<void> {
  const res = await apiFetch('/api/tasks/add-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskId, amount }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || 'ADD_PAYMENT_FAILED');
  }
}

/**
 * إلغاء ربط رسالة دفع من مهمة (للأدمن فقط — يُفرض السيرفر-سايد)
 */
export async function unlinkSmsPaymentFromTask(
  paymentId: string,
  taskId: string
): Promise<{ success: boolean; error?: string }> {
  const res = await apiFetch('/api/tasks/unlink-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentId, taskId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (data?.error === 'forbidden') {
      return { success: false, error: 'فقط الأدمن يمكنه إلغاء ربط رسائل الدفع' };
    }
    return { success: false, error: data?.error || 'UNLINK_FAILED' };
  }
  return { success: true };
}

/**
 * تنسيق عرض رسالة الدفع في القائمة المنسدلة
 */
export function formatSmsPaymentForDropdown(payment: SmsPayment): string {
  const amount = payment.extractedAmount 
    ? `${payment.extractedAmount} جنيه` 
    : 'مبلغ غير محدد';
  
  const name = payment.senderName || 'اسم غير محدد';
  
  const date = payment.receivedAt?.toDate?.();
  const timeStr = date 
    ? date.toLocaleString('ar-EG-u-nu-latn', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  const wallet = payment.receiverNumber 
    ? `(${payment.receiverNumber.slice(-4)})` 
    : '';

  return `${amount} - ${name} - ${timeStr} ${wallet}`.trim();
}
