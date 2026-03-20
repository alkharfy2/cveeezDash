import { NextRequest, NextResponse } from 'next/server';
import { getFirestore } from 'firebase/firestore';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { getApps, getApp, initializeApp } from 'firebase/app';
import { collection, query, where, getDocs, Timestamp } from 'firebase/firestore';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Get Firestore instance
const getDb = () => {
  const app = getApps().length ? getApp() : initializeApp({
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  });
  return getFirestore(app);
};

interface BankTransaction {
  amount: number;
  senderName: string;
  date: string;
  time: string;
  description: string;
  reference?: string;
}

interface TaskPayment {
  taskId: string;
  taskRef: string;
  clientName: string;
  clientPhone: string;
  amount: number;
  paymentMethod: string;
  paymentDate?: string;
  senderName?: string;
}

interface MatchedTransaction {
  pdfTransaction: BankTransaction;
  taskPayment: TaskPayment;
  matchConfidence: 'high' | 'medium' | 'low';
}

interface MissingTransaction {
  taskPayment: TaskPayment;
  reason: string;
}

interface ComparisonResult {
  success: boolean;
  comparisonId?: string;
  month: string;
  summary: {
    totalInPdf: number;
    totalInSystem: number;
    matchedCount: number;
    missingCount: number;
    totalAmountPdf: number;
    totalAmountSystem: number;
  };
  matched: MatchedTransaction[];
  missing: MissingTransaction[];
  error?: string;
}

/**
 * مقارنة تحويلات InstaPay من PDF مع المسجلة في النظام
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const body = await request.json();
    const { 
      pdfTransactions, 
      month, 
    }: { 
      pdfTransactions: BankTransaction[]; 
      month: string; 
    } = body;

    if (!pdfTransactions || !Array.isArray(pdfTransactions)) {
      return NextResponse.json<ComparisonResult>(
        { 
          success: false, 
          month: '', 
          summary: { totalInPdf: 0, totalInSystem: 0, matchedCount: 0, missingCount: 0, totalAmountPdf: 0, totalAmountSystem: 0 },
          matched: [],
          missing: [],
          error: 'يجب توفير بيانات المعاملات من ملف PDF' 
        },
        { status: 400 }
      );
    }

    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return NextResponse.json<ComparisonResult>(
        { 
          success: false, 
          month: '', 
          summary: { totalInPdf: 0, totalInSystem: 0, matchedCount: 0, missingCount: 0, totalAmountPdf: 0, totalAmountSystem: 0 },
          matched: [],
          missing: [],
          error: 'يجب تحديد الشهر بصيغة YYYY-MM' 
        },
        { status: 400 }
      );
    }

    // حساب بداية ونهاية الشهر
    const [year, monthNum] = month.split('-').map(Number);
    const startOfMonth = new Date(year, monthNum - 1, 1);
    const endOfMonth = new Date(year, monthNum, 0, 23, 59, 59, 999);

    console.log(`Comparing InstaPay for ${month}: ${startOfMonth.toISOString()} to ${endOfMonth.toISOString()}`);

    const db = getDb();
    
    // جلب المهام التي تحتوي على تحويلات InstaPay في هذا الشهر
    const tasksRef = collection(db, 'tasks');
    const tasksQuery1 = query(
      tasksRef,
      where('paymentMethod', '==', 'instapay'),
      where('createdAt', '>=', Timestamp.fromDate(startOfMonth)),
      where('createdAt', '<=', Timestamp.fromDate(endOfMonth))
    );
    const tasksSnapshot = await getDocs(tasksQuery1);

    // أيضاً نجلب المهام التي paymentMethod2 === 'instapay'
    const tasksQuery2 = query(
      tasksRef,
      where('paymentMethod2', '==', 'instapay'),
      where('createdAt', '>=', Timestamp.fromDate(startOfMonth)),
      where('createdAt', '<=', Timestamp.fromDate(endOfMonth))
    );
    const tasksSnapshot2 = await getDocs(tasksQuery2);

    // دمج النتائج
    const allTasks = new Map();
    
    tasksSnapshot.docs.forEach((doc: QueryDocumentSnapshot<DocumentData>) => {
      const data = doc.data();
      allTasks.set(doc.id, {
        taskId: doc.id,
        taskRef: data.taskRef || doc.id.slice(-6),
        clientName: data.clientName || 'غير معروف',
        clientPhone: data.clientPhone || '',
        amount: data.financialPaid || data.financialTotal || 0,
        paymentMethod: 'instapay',
        paymentDate: data.createdAt?.toDate?.()?.toISOString(),
        senderName: data.extractedSenderName || undefined,
      });
    });

    tasksSnapshot2.docs.forEach((doc: QueryDocumentSnapshot<DocumentData>) => {
      if (!allTasks.has(doc.id)) {
        const data = doc.data();
        allTasks.set(doc.id, {
          taskId: doc.id,
          taskRef: data.taskRef || doc.id.slice(-6),
          clientName: data.clientName || 'غير معروف',
          clientPhone: data.clientPhone || '',
          amount: data.financialPaid || data.financialTotal || 0,
          paymentMethod: 'instapay',
          paymentDate: data.createdAt?.toDate?.()?.toISOString(),
          senderName: data.extractedSenderName || undefined,
        });
      }
    });

    const systemPayments: TaskPayment[] = Array.from(allTasks.values());
    
    console.log(`Found ${systemPayments.length} InstaPay payments in system for ${month}`);
    console.log(`Found ${pdfTransactions.length} transactions in PDF`);

    // مقارنة المعاملات
    const matched: MatchedTransaction[] = [];
    const missing: MissingTransaction[] = [];
    const matchedPdfIndices = new Set<number>();

    // المقارنة: لكل معاملة في النظام، نبحث عن مطابقة في PDF
    for (const systemPayment of systemPayments) {
      let bestMatch: { index: number; confidence: 'high' | 'medium' | 'low' } | null = null;
      let bestScore = 0;

      for (let i = 0; i < pdfTransactions.length; i++) {
        if (matchedPdfIndices.has(i)) continue;
        
        const pdfTx = pdfTransactions[i];
        const score = calculateMatchScore(systemPayment, pdfTx);
        
        if (score > bestScore && score >= 50) {
          bestScore = score;
          bestMatch = {
            index: i,
            confidence: score >= 80 ? 'high' : score >= 60 ? 'medium' : 'low',
          };
        }
      }

      if (bestMatch) {
        matched.push({
          pdfTransaction: pdfTransactions[bestMatch.index],
          taskPayment: systemPayment,
          matchConfidence: bestMatch.confidence,
        });
        matchedPdfIndices.add(bestMatch.index);
      } else {
        missing.push({
          taskPayment: systemPayment,
          reason: 'لم يتم العثور على هذه المعاملة في كشف البنك',
        });
      }
    }

    // حساب الملخص
    const summary = {
      totalInPdf: pdfTransactions.length,
      totalInSystem: systemPayments.length,
      matchedCount: matched.length,
      missingCount: missing.length,
      totalAmountPdf: pdfTransactions.reduce((sum, t) => sum + t.amount, 0),
      totalAmountSystem: systemPayments.reduce((sum, t) => sum + t.amount, 0),
    };

    // لا نحفظ في Firestore - نرجع النتيجة مباشرة
    const comparisonId = `comparison_${Date.now()}`;

    console.log(`Comparison completed: ${matched.length} matched, ${missing.length} missing`);

    return NextResponse.json<ComparisonResult>({
      success: true,
      comparisonId,
      month,
      summary,
      matched,
      missing,
    });

  } catch (error: any) {
    console.error('Error comparing InstaPay:', error);
    return NextResponse.json<ComparisonResult>(
      { 
        success: false, 
        month: '', 
        summary: { totalInPdf: 0, totalInSystem: 0, matchedCount: 0, missingCount: 0, totalAmountPdf: 0, totalAmountSystem: 0 },
        matched: [],
        missing: [],
        error: error.message || 'حدث خطأ أثناء المقارنة' 
      },
      { status: 500 }
    );
  }
}

/**
 * حساب نقاط التطابق بين معاملة النظام ومعاملة PDF
 */
function calculateMatchScore(systemPayment: TaskPayment, pdfTransaction: BankTransaction): number {
  let score = 0;
  
  // مقارنة المبلغ (50 نقطة إذا متطابق، 30 إذا فرق ±5 جنيه)
  const amountDiff = Math.abs(systemPayment.amount - pdfTransaction.amount);
  if (amountDiff === 0) {
    score += 50;
  } else if (amountDiff <= 1) {
    score += 45;
  } else if (amountDiff <= 5) {
    score += 30;
  } else if (amountDiff <= 10) {
    score += 15;
  }
  
  // مقارنة الاسم (30 نقطة)
  const nameSimilarity = calculateNameSimilarity(
    systemPayment.clientName,
    pdfTransaction.senderName
  );
  score += Math.round(nameSimilarity * 30);
  
  // مقارنة التاريخ (20 نقطة)
  if (systemPayment.paymentDate && pdfTransaction.date) {
    const systemDate = new Date(systemPayment.paymentDate);
    const pdfDate = parseArabicDate(pdfTransaction.date);
    
    if (pdfDate) {
      const daysDiff = Math.abs(
        (systemDate.getTime() - pdfDate.getTime()) / (1000 * 60 * 60 * 24)
      );
      
      if (daysDiff === 0) {
        score += 20;
      } else if (daysDiff <= 1) {
        score += 15;
      } else if (daysDiff <= 3) {
        score += 10;
      }
    }
  }
  
  return score;
}

/**
 * حساب تشابه الأسماء
 */
function calculateNameSimilarity(name1: string, name2: string): number {
  if (!name1 || !name2) return 0;
  
  // تنظيف الأسماء
  const clean1 = name1.toLowerCase().replace(/[^\w\u0600-\u06FF\s]/g, '').trim();
  const clean2 = name2.toLowerCase().replace(/[^\w\u0600-\u06FF\s]/g, '').trim();
  
  if (clean1 === clean2) return 1;
  if (clean1.includes(clean2) || clean2.includes(clean1)) return 0.8;
  
  // Levenshtein distance
  const distance = levenshteinDistance(clean1, clean2);
  const maxLen = Math.max(clean1.length, clean2.length);
  
  if (maxLen === 0) return 0;
  
  return Math.max(0, 1 - distance / maxLen);
}

/**
 * Levenshtein Distance Algorithm
 */
function levenshteinDistance(str1: string, str2: string): number {
  const m = str1.length;
  const n = str2.length;
  
  const dp: number[][] = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));
  
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (str1[i - 1] === str2[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = 1 + Math.min(
          dp[i - 1][j],     // deletion
          dp[i][j - 1],     // insertion
          dp[i - 1][j - 1]  // substitution
        );
      }
    }
  }
  
  return dp[m][n];
}

/**
 * تحويل التاريخ العربي إلى Date
 */
function parseArabicDate(dateStr: string): Date | null {
  try {
    const arabicMonths: Record<string, number> = {
      'يناير': 0, 'فبراير': 1, 'مارس': 2, 'أبريل': 3,
      'مايو': 4, 'يونيو': 5, 'يوليو': 6, 'أغسطس': 7,
      'سبتمبر': 8, 'أكتوبر': 9, 'نوفمبر': 10, 'ديسمبر': 11,
      'jan': 0, 'feb': 1, 'mar': 2, 'apr': 3,
      'may': 4, 'jun': 5, 'jul': 6, 'aug': 7,
      'sep': 8, 'oct': 9, 'nov': 10, 'dec': 11,
    };
    
    // نمط DD-MMM-YYYY
    let match = dateStr.match(/(\d{1,2})[-\/](\w+)[-\/](\d{2,4})/i);
    if (match) {
      const day = parseInt(match[1]);
      const monthStr = match[2].toLowerCase();
      let year = parseInt(match[3]);
      if (year < 100) year += 2000;
      
      const month = arabicMonths[monthStr] ?? parseInt(monthStr) - 1;
      if (!isNaN(month) && month >= 0 && month <= 11) {
        return new Date(year, month, day);
      }
    }
    
    // نمط YYYY-MM-DD
    match = dateStr.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
    if (match) {
      return new Date(parseInt(match[1]), parseInt(match[2]) - 1, parseInt(match[3]));
    }
    
    return null;
  } catch {
    return null;
  }
}
