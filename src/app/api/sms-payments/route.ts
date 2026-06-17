import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert, App, ServiceAccount } from 'firebase-admin/app';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { KNOWN_WALLET_NUMBERS, WALLET_NUMBERS_LIST } from '@/lib/constants';
import { extractReference, extractPayerPhone, detectProvider } from '@/lib/payment-sms-parse';
import { runAutoMatch } from '@/lib/server/payment-matcher';

// تهيئة Firebase Admin
let app: App | undefined;
let db: ReturnType<typeof getFirestore> | null = null;
let initError: string | null = null;

function initializeFirebaseAdmin() {
  if (getApps().length > 0) {
    app = getApps()[0];
    db = getFirestore(app);
    return;
  }
  
  // Try to use FIREBASE_SERVICE_ACCOUNT first (full JSON)
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  
  if (serviceAccountJson) {
    try {
      const serviceAccount = JSON.parse(serviceAccountJson) as ServiceAccount;
      app = initializeApp({
        credential: cert(serviceAccount),
      });
      db = getFirestore(app);
      console.log('Firebase Admin initialized successfully with service account JSON');
      return;
    } catch (error) {
      console.error('Failed to parse FIREBASE_SERVICE_ACCOUNT:', error);
    }
  }
  
  // Fallback to individual credentials
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;



  if (!projectId || !clientEmail || !privateKey) {
    initError = `Missing credentials: projectId=${!!projectId}, clientEmail=${!!clientEmail}, privateKey=${!!privateKey}`;
    console.error('Firebase Admin credentials not configured:', initError);
    return;
  }

  // Handle different formats of private key
  // Replace literal \n with actual newlines
  if (privateKey.includes('\\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  
  // Also handle case where newlines are already proper but key has extra quotes
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  try {
    app = initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
    });
    db = getFirestore(app);
    console.log('Firebase Admin initialized successfully');
  } catch (error) {
    initError = error instanceof Error ? error.message : String(error);
    console.error('Firebase Admin initialization error:', initError);
  }
}

// Regex patterns لاستخراج المبلغ من رسائل البنوك المختلفة
const AMOUNT_PATTERNS = [
  // InstaPay / CIB
  /(?:تم إضافة|تم استلام|received|credited|deposited)\s*(?:مبلغ)?\s*(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)\s*(?:EGP|جنيه|ج\.م|LE)?/i,
  // Vodafone Cash
  /(?:تم تحويل|تم استلام|received)\s*(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)\s*(?:EGP|جنيه|ج\.م)?/i,
  // Generic amount pattern
  /(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)\s*(?:EGP|جنيه|ج\.م|LE)/i,
  // Amount with "مبلغ"
  /مبلغ\s*(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)/i,
  // English patterns
  /EGP\s*(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)/i,
  /Amount:\s*(\d{1,3}(?:[,،]\d{3})*(?:\.\d{2})?)/i,
];

// Regex للعملة
const CURRENCY_PATTERNS = [
  { pattern: /EGP|جنيه|ج\.م|LE/i, currency: 'EGP' },
  { pattern: /USD|\$/i, currency: 'USD' },
  { pattern: /SAR|ريال/i, currency: 'SAR' },
];

/**
 * استخراج المبلغ من نص الرسالة
 */
function extractAmount(message: string): number | null {
  for (const pattern of AMOUNT_PATTERNS) {
    const match = message.match(pattern);
    if (match && match[1]) {
      // تنظيف المبلغ وتحويله لرقم
      const cleanAmount = match[1].replace(/[,،]/g, '');
      const amount = parseFloat(cleanAmount);
      if (!isNaN(amount) && amount > 0) {
        return amount;
      }
    }
  }
  return null;
}

/**
 * استخراج العملة من نص الرسالة
 */
function extractCurrency(message: string): string {
  for (const { pattern, currency } of CURRENCY_PATTERNS) {
    if (pattern.test(message)) {
      return currency;
    }
  }
  return 'EGP'; // العملة الافتراضية
}

/**
 * تنظيف رقم الهاتف وتحويله للصيغة الموحدة
 */
function normalizePhoneNumber(phone: string): string {
  // إزالة كل شيء ما عدا الأرقام
  let cleaned = phone.replace(/[^0-9]/g, '');
  
  // إذا بدأ بـ 20، أزله
  if (cleaned.startsWith('20')) {
    cleaned = '0' + cleaned.substring(2);
  }
  
  // إذا لم يبدأ بـ 0، أضفه
  if (!cleaned.startsWith('0') && cleaned.length === 10) {
    cleaned = '0' + cleaned;
  }
  
  return cleaned;
}

/**
 * استخراج رقم المحفظة المستلمة من SIM أو نص الرسالة
 */
function extractReceiverNumber(message: string, sim?: string): string | null {
  // 1. أولاً، تحقق من SIM parameter إذا كان موجوداً (الطريقة الأساسية)
  if (sim) {
    const normalizedSim = normalizePhoneNumber(sim);
    console.log('SIM received:', sim, '-> normalized:', normalizedSim);
    
    // تحقق مباشرة من الـ mapping
    if (KNOWN_WALLET_NUMBERS[normalizedSim]) {
      console.log('Matched wallet:', KNOWN_WALLET_NUMBERS[normalizedSim]);
      return KNOWN_WALLET_NUMBERS[normalizedSim];
    }
    
    // تحقق بدون الصفر الأول
    const simWithoutZero = normalizedSim.startsWith('0') ? normalizedSim.substring(1) : normalizedSim;
    for (const [simNumber, walletNumber] of Object.entries(KNOWN_WALLET_NUMBERS)) {
      const knownWithoutZero = simNumber.startsWith('0') ? simNumber.substring(1) : simNumber;
      if (simWithoutZero === knownWithoutZero || normalizedSim === simNumber) {
        console.log('Matched wallet (partial):', walletNumber);
        return walletNumber;
      }
    }
  }
  
  // 2. ابحث في نص الرسالة عن أرقام المحافظ المعروفة (احتياطي)
  const messageClean = message.replace(/[\s\-\.]/g, '');
  
  for (const wallet of WALLET_NUMBERS_LIST) {
    // تحقق من وجود الرقم بصيغ مختلفة
    const variations = [
      wallet,                           // 01065236963
      wallet.substring(1),              // 1065236963
      '20' + wallet.substring(1),       // 201065236963
      '+20' + wallet.substring(1),      // +201065236963
    ];
    
    for (const variation of variations) {
      if (messageClean.includes(variation)) {
        return wallet;
      }
    }
  }
  
  // 3. إذا تم إرسال SIM ولم نتعرف عليه، احفظه كما هو
  if (sim) {
    const normalizedSim = normalizePhoneNumber(sim);
    if (normalizedSim.length >= 10) {
      return normalizedSim;
    }
  }
  
  return null;
}

// أنماط استخراج اسم المرسل من رسائل VF-Cash والبنوك
const SENDER_NAME_PATTERNS = [
  // VF-Cash الرئيسي: "المسجل بإسم Samar M Mohamed" أو "المسجل باسم"
  /المسجل\s*(?:بإسم|باسم|بأسم)\s+([A-Za-z\u0600-\u06FF\s\.]+?)(?:\s*(?:رصيدك|رصيد|$))/i,
  
  // VF-Cash بالإنجليزية: "registered as MOHAMED AHMED"
  /registered\s+(?:as|name)\s+([A-Za-z\s\.]+?)(?:\s*(?:balance|current|$))/i,
  
  // VF-Cash الشائعة: "Cash-in 200.00 EGP from MOHAMED AHMED IBRAHIM..."
  /Cash[- ]?in\s+[\d,\.]+\s*(?:EGP|جنيه)?\s*from\s+([A-Za-z\u0600-\u06FF\s]{3,50}?)(?:\s*(?:\d|Ref|ref|TX|$))/i,
  
  // VF-Cash: "تم استلام 200 جنيه من محمد أحمد"
  /(?:تم استلام|استلمت)\s*[\d,\.]+\s*(?:جنيه|EGP|ج\.م)?\s*(?:من)\s+([^\d\n\r]{3,50})/i,
  
  // VF-Cash: "Received 200 EGP from MOHAMED AHMED"
  /(?:received|Received)\s+[\d,\.]+\s*(?:EGP|جنيه)?\s*from\s+([A-Za-z\u0600-\u06FF\s]{3,50}?)(?:\s*(?:\d|Ref|$))/i,
  
  // VF-Cash: "تحويل من محمد أحمد بمبلغ..."
  /(?:تحويل|transfer)\s+(?:من|from)\s+([^\d\n\r]{3,50}?)(?:\s*(?:بمبلغ|مبلغ|amount|$))/i,
  
  // "من: محمد أحمد" أو "From: Mohammed Ahmed"
  /(?:من|from|sender)[\s:]+([A-Za-z\u0600-\u06FF\s]{3,50}?)(?:\s*(?:\n|\r|$|بمبلغ|مبلغ|amount|\d))/i,
  
  // "اسم المرسل: محمد أحمد"
  /(?:اسم المرسل|sender name|المرسل)[\s:]+([^\d\n\r]{3,50}?)(?:\s*(?:\n|\r|$))/i,
  
  // InstaPay: "من حساب محمد أحمد"
  /(?:من حساب|from account)\s+([^\d\n\r]{3,50}?)(?:\s*(?:رقم|إلى|$))/i,
  
  // نمط عام: بحث عن اسم بعد "from" مباشرة
  /from\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){1,3})/,
];

/**
 * استخراج اسم المرسل من نص الرسالة
 */
function extractSenderName(message: string): string | null {
  if (!message) return null;
  
  for (const pattern of SENDER_NAME_PATTERNS) {
    const match = message.match(pattern);
    if (match && match[1]) {
      // تنظيف الاسم
      let name = match[1]
        .trim()
        .replace(/[\d]/g, '') // إزالة الأرقام
        .replace(/\s+/g, ' ') // توحيد المسافات
        .replace(/[^\u0600-\u06FFa-zA-Z\s]/g, '') // إبقاء الحروف العربية والإنجليزية فقط
        .trim();
      
      // تحقق أن الاسم يحتوي على كلمتين على الأقل أو 5 أحرف
      if (name.length >= 5 || name.split(' ').length >= 2) {
        return name;
      }
    }
  }
  
  return null;
}

interface SmsInput { sender?: string; message: string; timestamp?: string; sim?: string }
interface SmsResult {
  duplicate?: boolean;
  id: string;
  extractedAmount: number | null;
  currency: string;
  receiverNumber: string | null;
  matchDecision?: string;
}

/**
 * المعالجة الموحّدة لرسالة دفع واردة (يستخدمها POST و GET) — استخراج الإشارات،
 * منع التكرار (بالرقم المرجعي أولاً ثم نص الرسالة)، الحفظ، ثم المطابقة التلقائية
 * (خلف مفتاح AUTO_MATCH_ENABLED). لا ترمي أبداً داخل مسار الاستقبال.
 */
async function processIncomingSms(
  database: ReturnType<typeof getFirestore>,
  input: SmsInput,
): Promise<SmsResult> {
  const { sender, message, timestamp, sim } = input;

  const extractedAmount = extractAmount(message);
  const currency = extractCurrency(message);
  const receiverNumber = extractReceiverNumber(message, sim);
  const senderName = extractSenderName(message);
  const reference = extractReference(message);
  const payerPhone = extractPayerPhone(message);
  const provider = detectProvider(sender, message);

  let messageTimestamp: Date = timestamp ? new Date(timestamp) : new Date();
  if (isNaN(messageTimestamp.getTime())) messageTimestamp = new Date();

  // منع التكرار: نفضّل الرقم المرجعي الثابت (idempotent)، وإلا نص الرسالة خلال 5 دقايق.
  try {
    if (reference) {
      const refDup = await database.collection('sms_payments').where('reference', '==', reference).limit(1).get();
      if (!refDup.empty) {
        return { duplicate: true, id: refDup.docs[0].id, extractedAmount, currency, receiverNumber };
      }
    } else {
      const dup = await database.collection('sms_payments')
        .where('message', '==', message)
        .orderBy('receivedAt', 'desc')
        .limit(1)
        .get();
      if (!dup.empty) {
        const last = dup.docs[0].data();
        const lastAt = last.receivedAt?.toDate?.() || new Date(0);
        if (lastAt > new Date(Date.now() - 5 * 60 * 1000)) {
          return { duplicate: true, id: dup.docs[0].id, extractedAmount, currency, receiverNumber };
        }
      }
    }
  } catch (e) {
    console.log('Duplicate check failed, continuing...', e);
  }

  const receivedAt = Timestamp.now();
  const smsPaymentData = {
    sender: sender || 'Unknown',
    message,
    extractedAmount,
    currency,
    timestamp: Timestamp.fromDate(messageTimestamp),
    receivedAt,
    sim: sim || null,
    receiverNumber,
    senderName: senderName || null,
    reference: reference || null,
    payerPhone: payerPhone || null,
    provider,
    isMatched: false,
    matchStatus: 'unmatched',
    matchedTaskId: null,
    matchedAt: null,
    matchedClientName: null,
    matchedFromScreenshot: null,
    matchConfidence: null,
    matchReasons: null,
    claimedTaskId: null,
    claimedClientName: null,
    notes: null,
  };

  const docRef = await database.collection('sms_payments').add(smsPaymentData);

  let matchDecision: string | undefined;
  if (process.env.AUTO_MATCH_ENABLED === 'true' && extractedAmount) {
    try {
      const res = await runAutoMatch(database, docRef.id, {
        extractedAmount,
        payerPhone: payerPhone || null,
        senderName: senderName || null,
        reference: reference || null,
        receivedAt,
      });
      matchDecision = res.decision;
    } catch (e) {
      console.error('[sms auto-match] failed:', e);
    }
  }

  return { id: docRef.id, extractedAmount, currency, receiverNumber, matchDecision };
}

/**
 * POST - استقبال رسالة SMS جديدة من SMS Forwarder
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 15, windowMs: 60_000 });
  if (limited) return limited;

  try {
    // تهيئة Firebase Admin
    initializeFirebaseAdmin();
    
    if (!db) {
      return NextResponse.json(
        { success: false, error: 'Database not configured' },
        { status: 500 }
      );
    }

    // التحقق من API Key
    const apiKey = request.headers.get('x-api-key');
    const validApiKey = process.env.SMS_API_KEY;

    if (!apiKey || apiKey !== validApiKey) {
      console.error('Unauthorized SMS API request');
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // قراءة بيانات الرسالة
    const body = await request.json();
    const { sender, message, timestamp, sim } = body;

    if (!message) {
      return NextResponse.json(
        { success: false, error: 'Message is required' },
        { status: 400 }
      );
    }

    const result = await processIncomingSms(db, { sender, message, timestamp, sim });

    if (result.duplicate) {
      return NextResponse.json({ success: true, id: result.id, message: 'Duplicate message ignored', duplicate: true });
    }

    console.log(`SMS Payment saved: ${result.id}, Amount: ${result.extractedAmount} ${result.currency}, Receiver: ${result.receiverNumber}, Match: ${result.matchDecision || 'off'}`);

    return NextResponse.json({
      success: true,
      id: result.id,
      extractedAmount: result.extractedAmount,
      currency: result.currency,
      receiverNumber: result.receiverNumber,
      match: result.matchDecision,
    });

  } catch (error) {
    console.error('Error processing SMS payment:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * PATCH - تحديث الرسائل القديمة لاستخراج أسماء المرسلين
 */
export async function PATCH(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 5, windowMs: 60_000 });
  if (limited) return limited;

  try {
    initializeFirebaseAdmin();
    
    if (!db) {
      return NextResponse.json(
        { success: false, error: 'Database not configured' },
        { status: 500 }
      );
    }

    // جلب الرسائل التي ليس لها اسم مرسل
    const snapshot = await db.collection('sms_payments')
      .where('senderName', '==', null)
      .limit(100)
      .get();

    let updated = 0;
    let failed = 0;
    const results: Array<{ id: string; message: string; extractedName: string | null }> = [];

    for (const docSnap of snapshot.docs) {
      const data = docSnap.data();
      const message = data.message;
      
      if (message) {
        const senderName = extractSenderName(message);
        
        if (senderName) {
          await docSnap.ref.update({ senderName });
          updated++;
          results.push({ id: docSnap.id, message: message.substring(0, 50), extractedName: senderName });
        } else {
          failed++;
          results.push({ id: docSnap.id, message: message.substring(0, 50), extractedName: null });
        }
      }
    }

    return NextResponse.json({
      success: true,
      total: snapshot.size,
      updated,
      failed,
      results: results.slice(0, 10), // عرض أول 10 نتائج فقط
    });

  } catch (error) {
    console.error('Error updating SMS payments:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * GET - استقبال رسالة SMS جديدة من SMS Forwarder (عبر URL parameters)
 */
export async function GET(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 30, windowMs: 60_000 });
  if (limited) return limited;

  try {
    // تهيئة Firebase Admin
    initializeFirebaseAdmin();
    
    if (!db) {
      return NextResponse.json(
        { success: false, error: 'Database not configured', details: initError },
        { status: 500 }
      );
    }

    const { searchParams } = new URL(request.url);
    
    // التحقق من API Key
    const apiKey = searchParams.get('key')?.trim();
    const validApiKey = process.env.SMS_API_KEY?.trim();

    // Debug logging
    console.log('SMS API - Received key:', apiKey ? `${apiKey.substring(0, 10)}...` : 'none');
    console.log('SMS API - Valid key exists:', !!validApiKey);

    if (!apiKey || !validApiKey || apiKey !== validApiKey) {
      console.error('Unauthorized SMS API request - Key mismatch');
      console.error('Received:', apiKey);
      console.error('Expected:', validApiKey);
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // قراءة بيانات الرسالة من URL parameters
    const message = searchParams.get('msg') || '';
    const sender = searchParams.get('sender') || searchParams.get('in-number') || 'Unknown';
    const timestamp = searchParams.get('time') || '';
    const sim = searchParams.get('sim') || searchParams.get('in-sim') || '';

    if (!message) {
      return NextResponse.json(
        { success: false, error: 'Message is required' },
        { status: 400 }
      );
    }

    const result = await processIncomingSms(db, { sender, message, timestamp, sim });

    if (result.duplicate) {
      return NextResponse.json({ success: true, id: result.id, message: 'Duplicate message ignored', duplicate: true });
    }

    console.log(`SMS Payment saved: ${result.id}, Amount: ${result.extractedAmount} ${result.currency}, Receiver: ${result.receiverNumber}, Match: ${result.matchDecision || 'off'}`);

    return NextResponse.json({
      success: true,
      id: result.id,
      extractedAmount: result.extractedAmount,
      currency: result.currency,
      receiverNumber: result.receiverNumber,
      match: result.matchDecision,
    });

  } catch (error) {
    console.error('Error processing SMS payment:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
