import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { requireOperator } from '@/lib/api-auth';

export const runtime = 'nodejs';
export const maxDuration = 60;

interface BankTransaction {
  amount: number;
  senderName: string;
  date: string;
  time: string;
  description: string;
  reference?: string;
}

interface ParseResult {
  success: boolean;
  transactions: BankTransaction[];
  totalTransactions: number;
  month?: string;
  error?: string;
}

/**
 * استخراج المعاملات من كشف البنك - نستخدم استخراج النص يدوياً
 * هذا الحل المؤقت يعتمد على إدخال المعاملات يدوياً أو نسخ/لصق النص
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;

  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  try {
    const contentType = request.headers.get('content-type') || '';
    
    let textContent = '';
    let month = '';
    
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = formData.get('file') as File;
      month = formData.get('month') as string || '';

      if (!file) {
        return NextResponse.json<ParseResult>(
          { success: false, transactions: [], totalTransactions: 0, error: 'يجب رفع ملف' },
          { status: 400 }
        );
      }

      // قراءة محتوى الملف كنص
      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      
      // محاولة استخراج النص من PDF باستخدام regex بسيط
      textContent = extractTextFromPDFBuffer(buffer);
      
      console.log('Extracted text length:', textContent.length);
      console.log('Text sample:', textContent.substring(0, 500));
      
    } else if (contentType.includes('application/json')) {
      const body = await request.json();
      textContent = body.text || '';
      month = body.month || '';
    }

    if (!textContent || textContent.length < 10) {
      // إذا لم نتمكن من استخراج النص، نرجع قائمة فارغة مع رسالة
      return NextResponse.json<ParseResult>({
        success: true,
        transactions: [],
        totalTransactions: 0,
        month: month || undefined,
        error: 'لم يتم العثور على نص قابل للقراءة في الملف. يرجى التأكد من أن الملف يحتوي على نص وليس صور فقط.',
      });
    }
    
    // استخراج المعاملات من النص
    const transactions = extractTransactions(textContent);

    // تصفية معاملات InstaPay فقط
    const instapayTransactions = transactions.filter(t => 
      t.description.includes('تحويل') || 
      t.description.includes('وارد') ||
      t.description.toLowerCase().includes('instapay') ||
      t.description.toLowerCase().includes('transfer')
    );

    console.log(`Found ${instapayTransactions.length} InstaPay transactions out of ${transactions.length} total`);

    return NextResponse.json<ParseResult>({
      success: true,
      transactions: instapayTransactions.length > 0 ? instapayTransactions : transactions,
      totalTransactions: instapayTransactions.length > 0 ? instapayTransactions.length : transactions.length,
      month: month || undefined,
    });

  } catch (error: any) {
    console.error('Error parsing:', error);
    return NextResponse.json<ParseResult>(
      { 
        success: false, 
        transactions: [], 
        totalTransactions: 0, 
        error: error.message || 'حدث خطأ أثناء قراءة الملف' 
      },
      { status: 500 }
    );
  }
}

/**
 * استخراج النص من PDF buffer باستخدام regex بسيط
 * هذه طريقة بدائية لكنها تعمل مع بعض ملفات PDF
 */
function extractTextFromPDFBuffer(buffer: Buffer): string {
  try {
    const pdfString = buffer.toString('latin1');
    
    // البحث عن النصوص بين أقواس في PDF
    const textMatches: string[] = [];
    
    // نمط 1: النصوص بين أقواس
    const pattern1 = /\(([^\)]+)\)/g;
    let match;
    while ((match = pattern1.exec(pdfString)) !== null) {
      const text = match[1];
      // تصفية النصوص المفيدة فقط
      if (text.length > 2 && !/^[0-9\s\.\,]+$/.test(text)) {
        textMatches.push(text);
      }
    }
    
    // نمط 2: البحث عن الأرقام (المبالغ)
    const amountPattern = /(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)/g;
    const amounts: string[] = [];
    while ((match = amountPattern.exec(pdfString)) !== null) {
      const amount = parseFloat(match[1].replace(/,/g, ''));
      if (amount >= 50 && amount <= 100000) {
        amounts.push(match[1]);
      }
    }
    
    // دمج النتائج
    const fullText = textMatches.join(' ') + ' ' + amounts.join(' ');
    
    return fullText;
  } catch (error) {
    console.error('Error extracting text from PDF:', error);
    return '';
  }
}

/**
 * استخراج المعاملات من النص
 */
function extractTransactions(text: string): BankTransaction[] {
  const transactions: BankTransaction[] = [];
  
  // تنظيف النص
  const cleanText = text.replace(/\s+/g, ' ').trim();
  
  // البحث عن أنماط المبالغ
  const amountPattern = /(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)/g;
  let match;
  const amounts: number[] = [];
  
  while ((match = amountPattern.exec(cleanText)) !== null) {
    const amountStr = match[1].replace(/[,،]/g, '');
    const amount = parseFloat(amountStr);
    if (amount >= 50 && amount <= 100000) {
      amounts.push(amount);
    }
  }
  
  // إنشاء معاملات من المبالغ المكتشفة
  const uniqueAmounts = [...new Set(amounts)];
  
  for (const amount of uniqueAmounts) {
    transactions.push({
      amount,
      senderName: 'غير معروف',
      date: '',
      time: '',
      description: `تحويل وارد - ${amount} جنيه`,
    });
  }
  
  // البحث عن أنماط أكثر تحديداً
  // نمط: تحويل داخلي وارد من [اسم]
  const transferPattern = /تحويل\s*(?:داخلي)?\s*(?:وارد)?\s*(?:من)?\s*([ء-ي\s]+)/gi;
  
  while ((match = transferPattern.exec(cleanText)) !== null) {
    const senderName = match[1].trim().slice(0, 30);
    if (senderName.length > 3) {
      // البحث عن مبلغ قريب
      const nearbyText = cleanText.substring(Math.max(0, match.index - 50), match.index + 100);
      const nearbyAmount = nearbyText.match(/(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)/);
      
      if (nearbyAmount) {
        const amount = parseFloat(nearbyAmount[1].replace(/[,،]/g, ''));
        if (amount >= 50 && amount <= 100000) {
          // تحقق من عدم التكرار
          const exists = transactions.some(t => Math.abs(t.amount - amount) < 1);
          if (!exists) {
            transactions.push({
              amount,
              senderName,
              date: '',
              time: '',
              description: `تحويل وارد من ${senderName}`,
            });
          }
        }
      }
    }
  }
  
  return transactions;
}
