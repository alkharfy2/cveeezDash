import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { findBestModerator } from '@/lib/whatsapp/distribution';
import { assignModerator } from '@/lib/whatsapp/conversations';
import { addConversationNote } from '@/lib/whatsapp-firestore';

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
 * توزيع محادثات AI تلقائياً عند دخول مودريتورز (أكتوبر 2026).
 * 
 * المحادثات التي مع AI تُحول **فوراً وتلقائياً** عند دخول مودريتور online.
 * التوزيع ذكي: لا يتم إرسال كل المحادثات لمودريتور واحد، بل توزيع عادل حسب الحمل.
 * 
 * الكرون يشتغل كل دقيقة للاستجابة السريعة.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();

    let distributed = 0;
    const MAX_PER_RUN = 10; // لمنع التحميل الزائد

    // البحث عن المحادثات مع AI
    for (const collection of ['whatsapp_conversations', 'sales_whatsapp_conversations']) {
      const aiConvs = await db.collection(collection)
        .where('status', '==', 'active')
        .where('assignedModerator', '==', 'AI')
        .where('assignedToAi', '==', true)
        .limit(MAX_PER_RUN * 2) // نقرأ أكثر للتأكد من وجود مرشحين
        .get();

      for (const doc of aiConvs.docs) {
        if (distributed >= MAX_PER_RUN) break;

        const data = doc.data();
        const clientName = data.clientName as string;
        
        // محاولة إيجاد مودريتور متاح
        const moderator = await findBestModerator(
          (data.brand as string | undefined),
          collection
        );

        // إذا لم يوجد مودريتور متاح أو النتيجة AI، نتخطى
        if (!moderator || moderator.isAi) continue;

        // تحويل المحادثة للمودريتور
        await assignModerator(doc.id, moderator.id, moderator.name, collection);

        await addConversationNote(
          doc.id,
          `🤖➡️👤 تحويل تلقائي من AI إلى ${moderator.name} (مودريتور متاح)`,
          'system',
          'نظام التوزيع الذكي',
          collection
        );

        console.log(`[ai-distribution] ${collection}/${doc.id}: AI → ${moderator.name}`);
        distributed++;
      }
    }

    return NextResponse.json({
      ok: true,
      distributed,
    });
  } catch (err) {
    console.error('[ai-distribution] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
