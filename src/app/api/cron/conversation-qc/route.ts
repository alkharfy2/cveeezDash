import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { runConversationQc } from '@/ai/flows/conversation-qc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * تقييم المحادثات **الإجباري** (قرار المالك، أغسطس 2026).
 *
 * كل محادثة — اللي اشترت واللي ما اشترتش — بياخد تقييم من الـAI على 6 معايير.
 * الدرجة بتتحول لحكم (إيجابي/محايد/سلبي) في `src/lib/conversation-rating.ts`،
 * ومنها لخصم أو مكافأة في المرتب.
 *
 * ── ليه كرون جديد مش الباتش الموجود ──────────────────────────────────────────
 * `/api/whatsapp/quality-check` عنده وضع باتش، بس بيفلتر على
 * `status == 'resolved'` — وde حقل بيتكتب مرة واحدة وما بيتمسحش أبدًا
 * (8,660 من 8,768 محادثة حالتها 'active'). يعني الباتش ده كان بيدور في مجموعة
 * شبه فاضية، وعشان كده مفيش محادثة اتقيّمت تلقائيًا ولا مرة. ومحدش كان بينادي
 * المسار ده أصلًا — لا كرون ولا زرار.
 *
 * الاختيار هنا على **السكوت**: محادثة عدّى عليها QUIET_HOURS من غير رسالة
 * جديدة اعتبرها خلصت. ده بيتقاس بـ`lastMessageAt` (فهرس مفرد تلقائي) والباقي
 * فلترة في الذاكرة على نتيجة صغيرة.
 */

/** محادثة ساكتة من أد إيه = «خلصت» وتستاهل تقييم. */
const QUIET_HOURS = 12;
/** ما بنرجعش أبعد من كده — محادثة قديمة جدًا تقييمها مالوش قيمة تشغيلية. */
const LOOKBACK_DAYS = 7;
/** سقف لكل تشغيلة: كل تقييم = نداء LLM، والكرون له حد زمني. */
const MAX_PER_RUN = 25;
/** أقل عدد رسايل نصية يخلي التقييم له معنى. */
const MIN_MESSAGES = 4;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const db = getAdminDb();
    const now = Date.now();
    const quietBefore = Timestamp.fromMillis(now - QUIET_HOURS * 3600_000);
    const lookbackFrom = Timestamp.fromMillis(now - LOOKBACK_DAYS * 24 * 3600_000);

    const snap = await db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', lookbackFrom)
      .where('lastMessageAt', '<=', quietBefore)
      .orderBy('lastMessageAt', 'desc')
      .limit(MAX_PER_RUN * 6)
      .get();

    const pending = snap.docs.filter((d) => {
      const c = d.data();
      if (c.qcChecked === true) return false;
      // محادثة بتاعت الـAI أو بلا صاحب: مفيش مودريتور نحاسبه على أدائها.
      const owner = c.assignedModerator as string | undefined;
      return !!owner && owner !== 'AI';
    }).slice(0, MAX_PER_RUN);

    let checked = 0;
    let skipped = 0;
    let failed = 0;

    for (const d of pending) {
      try {
        const r = await qcOne(db, d.id, d.data());
        if (r === 'checked') checked++; else skipped++;
      } catch (e) {
        failed++;
        console.error(`[conversation-qc] ${d.id} failed`, e);
      }
    }

    return NextResponse.json({
      ok: true,
      candidates: pending.length,
      checked,
      skipped,
      failed,
      // لو ده بيفضل كبير، الكرون مش بيلحق ولازم يزيد تكراره أو سقفه.
      remaining: Math.max(0, snap.docs.filter((d) => d.data().qcChecked !== true).length - pending.length),
    });
  } catch (err) {
    console.error('[conversation-qc] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

async function qcOne(
  db: FirebaseFirestore.Firestore,
  conversationId: string,
  conv: FirebaseFirestore.DocumentData,
): Promise<'checked' | 'skipped'> {
  const now = Timestamp.now();
  const moderatorId = (conv.assignedModerator as string) || '';
  const moderatorName = (conv.assignedModeratorName as string) || 'غير معيّن';

  const msgsSnap = await db.collection('whatsapp_messages')
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'asc')
    .limit(100)
    .get();

  const messages = msgsSnap.docs
    .map((doc) => {
      const m = doc.data();
      const text = (m.content as { text?: string } | undefined)?.text;
      if (!text || !text.trim()) return null;
      const ts = m.timestamp as FirebaseFirestore.Timestamp | undefined;
      return {
        direction: (m.direction as string) === 'inbound' ? 'inbound' as const : 'outbound' as const,
        text,
        timestamp: ts?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  // محادثة قصيرة أوي: بنعلّمها «متفحوصة» من غير درجة عشان الكرون ما يفضلش
  // يحاول عليها كل مرة ويسدّ السقف. من غير العلامة دي، الرسايل القصيرة كانت
  // هتتراكم في المقدمة وتمنع المحادثات الحقيقية من التقييم.
  if (messages.length < MIN_MESSAGES) {
    await db.collection('whatsapp_conversations').doc(conversationId).update({
      qcChecked: true,
      qcSkippedReason: 'too_short',
      qcCheckedAt: now,
    });
    return 'skipped';
  }

  const qc = await runConversationQc({ messages, moderatorName });

  await db.collection('conversation_quality').add({
    conversationId,
    moderatorId,
    moderatorName,
    // `hasSale` بيتخزّن وقت التقييم عشان تقارير المالك تقدر تفصل بين
    // «محادثة اشترت» و«محادثة ما اشترتش» من غير ما تقرا المحادثة تاني.
    hasSale: conv.ownerLocked === true || (conv.tags as string[] | undefined)?.includes('completed') === true,
    // العميل ممكن يكون قيّم **قبل** ما الكرون يوصل للمحادثة. `saveFeedbackRating`
    // بتحدّث مستندات التقييم الموجودة، لكن مفيش مستند وقتها — فبناخد الرأي من
    // المحادثة هنا. من غير السطر ده كل تقييم عميل بيسبق الكرون كان بيضيع.
    ...(typeof conv.feedbackRating === 'number' && conv.feedbackRating > 0
      ? { clientRating: conv.feedbackRating, clientRatingAt: conv.feedbackAt ?? now }
      : {}),
    scores: {
      score: qc.score,
      responseTime: qc.responseTime,
      diagnosticQuestion: qc.diagnosticQuestion,
      rightPackage: qc.rightPackage,
      valueBeforePrice: qc.valueBeforePrice,
      downsell: qc.downsell,
      followUp: qc.followUp,
      summary: qc.summary,
      checkedAt: now,
    },
    source: 'cron',
    createdAt: now,
  });

  await db.collection('whatsapp_conversations').doc(conversationId).update({
    qcChecked: true,
    qcScore: qc.score,
    qcCheckedAt: now,
    qcSkippedReason: null,
  });

  return 'checked';
}
