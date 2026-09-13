import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { runConversationQc } from '@/ai/flows/conversation-qc';
import { requireOperator } from '@/lib/api-auth';

function getDb() {
  if (getApps().length === 0) {
    const svcJson = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (svcJson) {
      initializeApp({ credential: cert(JSON.parse(svcJson)) });
    } else {
      const projectId = process.env.FIREBASE_PROJECT_ID;
      const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
      let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
      if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
      privateKey = privateKey.replace(/^["']|["']$/g, '');
      initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
    }
  }
  return getFirestore();
}

/**
 * POST /api/whatsapp/quality-check
 *
 * Two modes:
 * 1. { conversationId: string } → analyze a single conversation
 * 2. { batch: true, limit?: number } → analyze unchecked resolved conversations
 */
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json();
    const { conversationId, batch, limit: batchLimit, channel } = body;

    if (!conversationId && !batch) {
      return NextResponse.json(
        { error: 'يرجى تحديد conversationId أو batch: true' },
        { status: 400 }
      );
    }

    const convsCollection = channel === 'promptmaster' ? 'sales_whatsapp_conversations' : 'whatsapp_conversations';
    const msgsCollection = channel === 'promptmaster' ? 'sales_whatsapp_messages' : 'whatsapp_messages';

    const db = getDb();
    const results: Array<{
      conversationId: string;
      moderatorName: string;
      score: number;
      success: boolean;
      error?: string;
    }> = [];

    if (conversationId) {
      // Single conversation mode
      const result = await analyzeConversation(db, conversationId, convsCollection, msgsCollection);
      results.push(result);
    } else {
      // Batch mode — analyze unchecked resolved conversations
      const maxBatch = Math.min(batchLimit || 10, 20); // Cap at 20 per batch
      const resolvedSnap = await db.collection(convsCollection)
        .where('status', '==', 'resolved')
        .limit(maxBatch * 3)
        .get();

      // Filter client-side to avoid composite index requirement
      const conversations = resolvedSnap.docs
        .filter(d => !d.data().qcChecked)
        .slice(0, maxBatch);

      for (const convDoc of conversations) {
        try {
          const result = await analyzeConversation(db, convDoc.id, convsCollection, msgsCollection);
          results.push(result);
        } catch (err) {
          results.push({
            conversationId: convDoc.id,
            moderatorName: '',
            score: 0,
            success: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    return NextResponse.json({
      analyzed: results.length,
      results,
      error: null,
    });
  } catch (err) {
    console.error('Quality check error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء تحليل الجودة' },
      { status: 500 }
    );
  }
}

async function analyzeConversation(
  db: FirebaseFirestore.Firestore,
  conversationId: string,
  convsCollection = 'whatsapp_conversations',
  msgsCollection = 'whatsapp_messages',
): Promise<{
  conversationId: string;
  moderatorName: string;
  score: number;
  success: boolean;
  error?: string;
}> {
  const now = Timestamp.now();

  // 1. Get conversation
  const convDoc = await db.collection(convsCollection).doc(conversationId).get();
  if (!convDoc.exists) {
    return { conversationId, moderatorName: '', score: 0, success: false, error: 'المحادثة غير موجودة' };
  }

  const convData = convDoc.data()!;
  const moderatorId = (convData.assignedModerator as string) || '';
  const moderatorName = (convData.assignedModeratorName as string) || 'غير معيّن';

  // 2. Get messages
  const msgsSnap = await db.collection(msgsCollection)
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'asc')
    .limit(100)
    .get();

  const textMessages = msgsSnap.docs
    .filter(doc => {
      const data = doc.data();
      const content = data.content as { text?: string } | undefined;
      return content?.text && content.text.trim();
    })
    .map(doc => {
      const data = doc.data();
      const content = data.content as { text?: string };
      const ts = data.timestamp as FirebaseFirestore.Timestamp;
      return {
        direction: (data.direction as string) === 'inbound' ? 'inbound' as const : 'outbound' as const,
        text: content.text!,
        timestamp: ts?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    });

  if (textMessages.length < 2) {
    return { conversationId, moderatorName, score: 0, success: false, error: 'المحادثة قصيرة جداً' };
  }

  // 3. Run QC flow (existing)
  const qcResult = await runConversationQc({
    messages: textMessages,
    moderatorName,
  });

  // 4. Save to conversation_quality collection
  await db.collection('conversation_quality').add({
    conversationId,
    moderatorId,
    moderatorName,
    scores: {
      score: qcResult.score,
      responseTime: qcResult.responseTime,
      diagnosticQuestion: qcResult.diagnosticQuestion,
      rightPackage: qcResult.rightPackage,
      valueBeforePrice: qcResult.valueBeforePrice,
      downsell: qcResult.downsell,
      followUp: qcResult.followUp,
      summary: qcResult.summary,
      checkedAt: now,
    },
    createdAt: now,
  });

  // 5. Mark conversation as QC checked
  await db.collection(convsCollection).doc(conversationId).update({
    qcChecked: true,
    qcScore: qcResult.score,
    qcCheckedAt: now,
    updatedAt: now,
  });

  // 6. Send notifications for low scores
  if (qcResult.score < 4) {
    // Notify moderator manager and admin
    const managersSnap = await db.collection('users')
      .where('role', 'in', ['admin', 'moderator_manager'])
      .get();

    for (const mgrDoc of managersSnap.docs) {
      await db.collection('notifications').add({
        userId: mgrDoc.id,
        title: `⚠️ محادثة بتقييم منخفض (${qcResult.score}/6)`,
        message: `المودريتور: ${moderatorName}\n${qcResult.summary}`,
        type: 'quality',
        link: `/dashboard/whatsapp?conversation=${conversationId}`,
        isRead: false,
        createdAt: now,
      });
    }
  }

  // 7. Check weekly average for moderator (if score is low)
  if (qcResult.score < 4 && moderatorId) {
    try {
      const weekAgo = Timestamp.fromMillis(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const weeklySnap = await db.collection('conversation_quality')
        .where('moderatorId', '==', moderatorId)
        .where('createdAt', '>=', weekAgo)
        .get();

      if (weeklySnap.size >= 3) { // Only meaningful with 3+ checks
        const totalScore = weeklySnap.docs.reduce((sum, doc) => {
          const scores = doc.data().scores as { score?: number };
          return sum + (scores?.score || 0);
        }, 0);
        const avgScore = totalScore / weeklySnap.size;

        if (avgScore < 4) {
          const adminsSnap = await db.collection('users')
            .where('role', '==', 'admin')
            .limit(3)
            .get();

          for (const adminDoc of adminsSnap.docs) {
            await db.collection('notifications').add({
              userId: adminDoc.id,
              title: `📉 ${moderatorName} — محتاج تدريب`,
              message: `متوسط الأسبوع: ${avgScore.toFixed(1)}/6 من ${weeklySnap.size} محادثة.\nتقييم منخفض بشكل مستمر.`,
              type: 'quality',
              link: `/dashboard/moderator-performance`,
              isRead: false,
              createdAt: now,
            });
          }
        }
      }
    } catch (weeklyErr) {
      console.error('Weekly average check failed (non-fatal):', weeklyErr);
    }
  }

  return {
    conversationId,
    moderatorName,
    score: qcResult.score,
    success: true,
  };
}
