import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^[\"']|[\"']$/g, '');
  initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
}

/**
 * نظام التنبيهات بعد أول رد من المودريتور (أكتوبر 2026).
 * 
 * بعد ما المودريتور يرد أول رد، المحادثة تصبح ملكه ولا يتم التحويل التلقائي.
 * لكن لو العميل رد والمودريتور ما ردش:
 * - بعد 5 دقائق: تنبيه واتساب شخصي للمودريتور
 * - بعد 10 دقائق: تنبيه واتساب شخصي تاني
 * - بعد 15 دقيقة: تنبيه لرقم الإدارة (01029010778)
 * 
 * الكرون يشتغل كل دقيقة للدقة العالية في التوقيتات.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const now = Date.now();

    let alert5min = 0;
    let alert10min = 0;
    let alert15min = 0;

    // رقم واتساب الإدارة للتصعيد النهائي
    const MANAGEMENT_PHONE = '201029010778'; // بدون + أو علامات

    // البحث عن المحادثات التي:
    // 1. حصل فيها أول رد من مودريتور (firstModeratorReplyAt موجود)
    // 2. آخر رسالة واردة من العميل
    // 3. الحالة active
    // 4. المودريتور المعين ليس AI
    for (const collection of ['whatsapp_conversations', 'sales_whatsapp_conversations']) {
      const convs = await db.collection(collection)
        .where('status', '==', 'active')
        .where('lastMessageDirection', '==', 'inbound')
        .where('firstModeratorReplyAt', '!=', null)
        .limit(100)
        .get();

      for (const doc of convs.docs) {
        const data = doc.data();
        const owner = data.assignedModerator as string | undefined;
        
        // تخطي المحادثات مع AI أو بدون مودريتور
        if (!owner || owner === 'AI') continue;

        const lastMessageAt = (data.lastMessageAt as Timestamp)?.toMillis() || 0;
        const timeSinceLastMessage = now - lastMessageAt;
        
        // يجب أن تكون الرسالة الأخيرة خلال آخر 30 دقيقة (لتجنب معالجة محادثات قديمة جداً)
        if (timeSinceLastMessage > 30 * 60 * 1000) continue;

        const lastAlertAt = (data.lastWhatsAppAlertAt as Timestamp | undefined)?.toMillis() || 0;
        const alertCount = (data.whatsAppAlertCount as number | undefined) || 0;
        const clientName = data.clientName as string;
        const clientPhone = data.clientPhone as string;
        const lastMessage = data.lastMessage as string;

        // ── التنبيه الأول: بعد 5 دقائق ──
        if (alertCount === 0 && timeSinceLastMessage >= 5 * 60 * 1000) {
          await sendWhatsAppAlert(owner, {
            type: 'first_alert',
            clientName,
            clientPhone,
            lastMessage,
            delayMinutes: Math.floor(timeSinceLastMessage / 60000),
          });

          await doc.ref.update({
            lastWhatsAppAlertAt: Timestamp.now(),
            whatsAppAlertCount: 1,
          });

          alert5min++;
          continue;
        }

        // ── التنبيه الثاني: بعد 10 دقائق (5 دقائق من التنبيه الأول) ──
        if (alertCount === 1 && timeSinceLastMessage >= 10 * 60 * 1000) {
          // تأكد من مرور 5 دقائق على الأقل من التنبيه الأول
          if (now - lastAlertAt < 5 * 60 * 1000) continue;

          await sendWhatsAppAlert(owner, {
            type: 'second_alert',
            clientName,
            clientPhone,
            lastMessage,
            delayMinutes: Math.floor(timeSinceLastMessage / 60000),
          });

          await doc.ref.update({
            lastWhatsAppAlertAt: Timestamp.now(),
            whatsAppAlertCount: 2,
          });

          alert10min++;
          continue;
        }

        // ── التنبيه النهائي: بعد 15 دقيقة - للإدارة ──
        if (alertCount === 2 && timeSinceLastMessage >= 15 * 60 * 1000) {
          // تأكد من مرور 5 دقائق على الأقل من التنبيه الثاني
          if (now - lastAlertAt < 5 * 60 * 1000) continue;

          // إرسال تنبيه للإدارة
          const moderatorName = data.assignedModeratorName as string | undefined;
          await sendManagementEscalation({
            moderatorName: moderatorName || owner,
            moderatorUid: owner,
            clientName,
            clientPhone,
            lastMessage,
            delayMinutes: Math.floor(timeSinceLastMessage / 60000),
            managementPhone: MANAGEMENT_PHONE,
          });

          await doc.ref.update({
            lastWhatsAppAlertAt: Timestamp.now(),
            whatsAppAlertCount: 3,
            escalationHistory: FieldValue.arrayUnion({
              from: owner,
              to: 'management',
              at: Timestamp.now(),
              reason: 'no_response_15min',
            }),
          });

          alert15min++;
        }
      }
    }

    return NextResponse.json({
      ok: true,
      alert5min,
      alert10min,
      alert15min,
    });
  } catch (err) {
    console.error('[post-reply-alerts] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/**
 * إرسال تنبيه واتساب شخصي للمودريتور
 */
async function sendWhatsAppAlert(moderatorUid: string, params: {
  type: 'first_alert' | 'second_alert';
  clientName: string;
  clientPhone: string;
  lastMessage: string;
  delayMinutes: number;
}) {
  try {
    // الحصول على رقم واتساب المودريتور من بياناته
    const db = getFirestore();
    const userDoc = await db.collection('users').doc(moderatorUid).get();
    const userData = userDoc.data();
    
    if (!userData?.personalWhatsApp) {
      console.warn(`[post-reply-alerts] لا يوجد رقم واتساب شخصي للمودريتور ${moderatorUid}`);
      return;
    }

    const moderatorPhone = userData.personalWhatsApp as string;
    const messagePreview = params.lastMessage.substring(0, 100);
    
    let alertMessage = '';
    if (params.type === 'first_alert') {
      alertMessage = `⏰ *تنبيه - عميل في انتظارك*\n\n` +
        `📱 العميل: ${params.clientName}\n` +
        `📞 الرقم: ${params.clientPhone}\n` +
        `⏱ التأخير: ${params.delayMinutes} دقيقة\n\n` +
        `💬 آخر رسالة:\n"${messagePreview}"\n\n` +
        `⚠️ يرجى الرد في أسرع وقت!`;
    } else {
      alertMessage = `🚨 *تنبيه ثاني - عميل مازال ينتظر*\n\n` +
        `📱 العميل: ${params.clientName}\n` +
        `📞 الرقم: ${params.clientPhone}\n` +
        `⏱ التأخير: ${params.delayMinutes} دقيقة\n\n` +
        `💬 آخر رسالة:\n"${messagePreview}"\n\n` +
        `⚠️ *إذا لم تتمكن من الرد، سيتم تصعيد الأمر للإدارة!*`;
    }

    // إرسال عبر WAHA API
    await sendWahaMessage(moderatorPhone, alertMessage);
    
    console.log(`[post-reply-alerts] تم إرسال ${params.type} للمودريتور ${moderatorUid}`);
  } catch (err) {
    console.error('[post-reply-alerts] فشل إرسال التنبيه:', err);
  }
}

/**
 * إرسال تنبيه تصعيد للإدارة
 */
async function sendManagementEscalation(params: {
  moderatorName: string;
  moderatorUid: string;
  clientName: string;
  clientPhone: string;
  lastMessage: string;
  delayMinutes: number;
  managementPhone: string;
}) {
  try {
    const messagePreview = params.lastMessage.substring(0, 150);
    
    const escalationMessage = `🔴 *تصعيد - تأخر في الرد*\n\n` +
      `👤 المودريتور: ${params.moderatorName}\n` +
      `📱 العميل: ${params.clientName}\n` +
      `📞 رقم العميل: ${params.clientPhone}\n` +
      `⏱ التأخير: ${params.delayMinutes} دقيقة\n\n` +
      `💬 آخر رسالة من العميل:\n"${messagePreview}"\n\n` +
      `⚠️ لم يتم الرد بعد تنبيهين على الواتساب الشخصي`;

    await sendWahaMessage(params.managementPhone, escalationMessage);
    
    console.log(`[post-reply-alerts] تم إرسال تصعيد للإدارة - المودريتور ${params.moderatorName}`);
  } catch (err) {
    console.error('[post-reply-alerts] فشل إرسال التصعيد للإدارة:', err);
  }
}

/**
 * إرسال رسالة واتساب عبر WAHA API
 */
async function sendWahaMessage(recipientPhone: string, text: string): Promise<void> {
  try {
    const WAHA_URL = process.env.WAHA_URL || process.env.NEXT_PUBLIC_WAHA_URL;
    const WAHA_API_KEY = process.env.WAHA_API_KEY;
    
    if (!WAHA_URL || !WAHA_API_KEY) {
      console.error('[post-reply-alerts] WAHA غير مكوّن');
      return;
    }

    // استخدام الجلسة الافتراضية (يجب تكوينها)
    const sessionId = process.env.WAHA_DEFAULT_SESSION || 'default';

    const response = await fetch(`${WAHA_URL}/api/sendText`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': WAHA_API_KEY,
      },
      body: JSON.stringify({
        session: sessionId,
        chatId: `${recipientPhone}@c.us`,
        text,
      }),
    });

    if (!response.ok) {
      throw new Error(`WAHA API error: ${response.status}`);
    }

    console.log(`[post-reply-alerts] تم إرسال رسالة لـ ${recipientPhone}`);
  } catch (err) {
    console.error('[post-reply-alerts] فشل إرسال رسالة WAHA:', err);
    throw err;
  }
}

