import { getDb, stripPlus, Timestamp } from './db';
import { findClientByPhone, linkToClient } from './conversations';
import { saveOutboundMessage } from './messages';
import { pipelineStage } from './pipeline-stage';
import { officialSendAddress, type OfficialAddressable } from './identity';

// ====== WhatsApp Analytics ======

export async function getWhatsAppAnalytics(startDate?: Date, endDate?: Date): Promise<{
  totalConversations: number;
  activeConversations: number;
  resolvedConversations: number;
  totalMessages: number;
  inboundMessages: number;
  outboundMessages: number;
  avgResponseTimeSeconds: number;
  aiSuggestionsCount: number;
  aiAutoSentCount: number;
  leadsCreated: number;
  moderatorStats: Array<{
    moderatorId: string;
    moderatorName: string;
    conversationCount: number;
    messageCount: number;
    avgResponseTime: number;
  }>;
  dailyMessages: Array<{ date: string; inbound: number; outbound: number }>;
}> {
  const db = getDb();
  const startTs = startDate ? Timestamp.fromDate(startDate) : undefined;
  const endTs = endDate ? Timestamp.fromDate(endDate) : undefined;

  const convsSnap = await db.collection('whatsapp_conversations').get();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allConvs = convsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Record<string, any>));
  const conversations = allConvs.filter(c => {
    if (!startTs && !endTs) return true;
    const createdAt = c.createdAt;
    if (!createdAt) return true;
    const ts = createdAt.toDate ? createdAt.toDate().getTime() : new Date(createdAt).getTime();
    if (startTs && ts < startTs.toDate().getTime()) return false;
    if (endTs && ts > endTs.toDate().getTime()) return false;
    return true;
  });

  const totalConversations = conversations.length;
  const activeConversations = conversations.filter(c => c.status === 'active').length;
  const resolvedConversations = conversations.filter(c => c.status === 'resolved').length;

  const convsWithResponse = conversations.filter(c => c.responseTimeSeconds && c.responseTimeSeconds > 0);
  const avgResponseTimeSeconds = convsWithResponse.length > 0
    ? Math.round(convsWithResponse.reduce((sum, c) => sum + (c.responseTimeSeconds as number), 0) / convsWithResponse.length)
    : 0;

  const moderatorMap: Record<string, { name: string; convs: number; msgs: number; totalResponse: number; responseCount: number }> = {};
  conversations.forEach(c => {
    const modId = c.assignedModerator as string;
    if (!modId) return;
    if (!moderatorMap[modId]) {
      moderatorMap[modId] = { name: (c.assignedModeratorName as string) || 'غير معروف', convs: 0, msgs: 0, totalResponse: 0, responseCount: 0 };
    }
    moderatorMap[modId].convs++;
    moderatorMap[modId].msgs += (c.messageCount as number) || 0;
    if (c.responseTimeSeconds && (c.responseTimeSeconds as number) > 0) {
      moderatorMap[modId].totalResponse += c.responseTimeSeconds as number;
      moderatorMap[modId].responseCount++;
    }
  });

  const moderatorStats = Object.entries(moderatorMap).map(([id, stats]) => ({
    moderatorId: id,
    moderatorName: stats.name,
    conversationCount: stats.convs,
    messageCount: stats.msgs,
    avgResponseTime: stats.responseCount > 0 ? Math.round(stats.totalResponse / stats.responseCount) : 0,
  }));

  const msgsSnap = await db.collection('whatsapp_messages').get();
  let inboundMessages = 0;
  let outboundMessages = 0;
  const dailyMap: Record<string, { inbound: number; outbound: number }> = {};

  msgsSnap.docs.forEach(doc => {
    const data = doc.data();
    const msgTs = data.timestamp;
    if (msgTs) {
      const msgTime = msgTs.toDate ? msgTs.toDate().getTime() : new Date(msgTs).getTime();
      if (startTs && msgTime < startTs.toDate().getTime()) return;
      if (endTs && msgTime > endTs.toDate().getTime()) return;
    }
    const direction = data.direction;
    if (direction === 'inbound') inboundMessages++;
    else outboundMessages++;

    if (msgTs) {
      const dateObj = msgTs.toDate ? msgTs.toDate() : new Date(msgTs);
      const dateStr = dateObj.toISOString().split('T')[0];
      if (!dailyMap[dateStr]) dailyMap[dateStr] = { inbound: 0, outbound: 0 };
      if (direction === 'inbound') dailyMap[dateStr].inbound++;
      else dailyMap[dateStr].outbound++;
    }
  });

  const dailyMessages = Object.entries(dailyMap)
    .map(([date, counts]) => ({ date, ...counts }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const totalMessages = inboundMessages + outboundMessages;

  const aiSnap = await db.collection('whatsapp_ai_suggestions').get();
  let aiSuggestionsCount = 0;
  let aiAutoSentCount = 0;
  aiSnap.docs.forEach(doc => {
    const d = doc.data();
    const aiCreated = d.createdAt;
    if (aiCreated) {
      const aiTime = aiCreated.toDate ? aiCreated.toDate().getTime() : new Date(aiCreated).getTime();
      if (startTs && aiTime < startTs.toDate().getTime()) return;
      if (endTs && aiTime > endTs.toDate().getTime()) return;
    }
    aiSuggestionsCount++;
    if (d.status === 'auto_sent') aiAutoSentCount++;
  });

  // «العملاء المحتملين» = المحادثات اللي بدأت في الفترة.
  //
  // كان بيعدّ مستندات `leads` (اتشالت، أغسطس 2026). المشكلة مكانتش في المجموعة
  // بس: الـlead مكانش بيتعمل غير بضغطة زرار أو بقرار من الـAI، فالرقم ده كان
  // بيقول «14% من العملاء» ويتعرض على إنه العملاء كلهم. دلوقتي كل محادثة عميل
  // محتمل بحكم وجودها — الرقم بقى حقيقي (وأكبر بكتير).
  let leadsCreated = 0;
  try {
    let q = db.collection('whatsapp_conversations') as FirebaseFirestore.Query;
    if (startTs) q = q.where('firstMessageAt', '>=', startTs);
    if (endTs) q = q.where('firstMessageAt', '<=', endTs);
    const convsSnap = await q.count().get();
    leadsCreated = convsSnap.data().count;
  } catch {
    leadsCreated = 0;
  }

  return {
    totalConversations, activeConversations, resolvedConversations,
    totalMessages, inboundMessages, outboundMessages,
    avgResponseTimeSeconds, aiSuggestionsCount, aiAutoSentCount,
    leadsCreated, moderatorStats, dailyMessages,
  };
}

// ====== CRM Client Details ======

export async function getClientForConversation(
  conversationId: string,
  conversationsCollection = 'whatsapp_conversations'
): Promise<{
  conversation: Record<string, unknown>;
  client: Record<string, unknown> | null;
  lead: Record<string, unknown> | null;
} | null> {
  const db = getDb();

  const convDoc = await db.collection(conversationsCollection).doc(conversationId).get();
  if (!convDoc.exists) return null;

  const convData = convDoc.data() as Record<string, unknown>;
  let client: Record<string, unknown> | null = null;
  let lead: Record<string, unknown> | null = null;

  if (convData.clientId) {
    const clientDoc = await db.collection('clients').doc(convData.clientId as string).get();
    if (clientDoc.exists) {
      client = { id: clientDoc.id, ...clientDoc.data() };
    }
  }

  if (!client && convData.clientPhone) {
    const clientId = await findClientByPhone(convData.clientPhone as string);
    if (clientId) {
      const clientDoc = await db.collection('clients').doc(clientId).get();
      if (clientDoc.exists) {
        client = { id: clientDoc.id, ...clientDoc.data() };
        await linkToClient(conversationId, clientId, conversationsCollection);
      }
    }
  }

  // مجموعة `leads` اتشالت — المحادثة هي السجل. بنرجّع «lead» مشتقّ بنفس الشكل
  // عشان المنادين ما يتكسروش، لكن مصدره المحادثة نفسها.
  lead = {
    id: convDoc.id,
    clientName: convData.clientName,
    clientPhone: convData.clientPhone,
    stage: pipelineStage(convData as Parameters<typeof pipelineStage>[0]),
    assignedModerator: convData.assignedModerator || '',
    assignedModeratorName: convData.assignedModeratorName || '',
    lostReason: convData.lostReason,
    whatsappConversationId: convDoc.id,
  };

  return { conversation: { id: convDoc.id, ...convData }, client, lead };
}

// ====== Customer Feedback System ======

export async function sendFeedbackRequest(
  conversationId: string
): Promise<{ sent: boolean; method: 'interactive' | 'text' | 'none'; reason?: string }> {
  const db = getDb();
  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists) return { sent: false, method: 'none', reason: 'conversation_not_found' };

  const conv = convSnap.data()!;
  if (conv.feedbackSent) return { sent: false, method: 'none', reason: 'already_sent' };

  // phone, else the BSUID of a username-only customer (interactive buttons are
  // deliverable to either — src/lib/whatsapp/identity.ts)
  const clientPhone = officialSendAddress({ id: conversationId, ...(conv as OfficialAddressable) });
  if (!clientPhone) return { sent: false, method: 'none' };

  const clientName = conv.clientName || 'عميلنا الكريم';
  const { sendInteractiveButtons, sendTextMessage } = await import('@/lib/whatsapp-api');

  const feedbackBody =
    `مرحباً ${clientName} 👋\n\n` +
    `تم الانتهاء من خدمتك بنجاح ✅\n` +
    `هذه رسالة تلقائية من نظام CVeeez.\n\n` +
    `نقدّر لو تقيّم تجربتك معنا — تقييمك يُعرض على الإدارة لتحسين جودة الخدمة وضمان رضاكم. 🙏`;

  const buttons = [
    { id: 'feedback_excellent', title: '⭐ ممتاز' },
    { id: 'feedback_good', title: '👍 جيد' },
    { id: 'feedback_poor', title: '👎 ضعيف' },
  ];

  await convRef.update({ feedbackSent: true, updatedAt: Timestamp.now() });

  try {
    const waMessageId = await sendInteractiveButtons(stripPlus(clientPhone), feedbackBody, buttons);
    await saveOutboundMessage({
      to: clientPhone,
      type: 'interactive',
      content: { text: feedbackBody, buttonReplyId: 'feedback_request', buttonReplyTitle: 'طلب تقييم' },
      waMessageId,
      sentBy: 'feedback-system',
    });
    return { sent: true, method: 'interactive' };
  } catch (interactiveError) {
    console.warn('Interactive feedback failed, falling back to text:', interactiveError);
    try {
      const textMsg =
        `مرحباً ${clientName} 👋\n\n` +
        `تم الانتهاء من خدمتك بنجاح ✅\n` +
        `نقدّر لو تقيّم تجربتك معنا:\n` +
        `⭐ ممتاز\n👍 جيد\n👎 ضعيف\n\n` +
        `(رد بكلمة واحدة: ممتاز / جيد / ضعيف)\n\n` +
        `تقييمك يُعرض على الإدارة لتحسين جودة الخدمة 🙏`;
      const waMessageId = await sendTextMessage(stripPlus(clientPhone), textMsg);
      await saveOutboundMessage({
        to: clientPhone,
        type: 'text',
        content: { text: textMsg },
        waMessageId,
        sentBy: 'feedback-system',
      });
      return { sent: true, method: 'text' };
    } catch (textError) {
      console.error('Text feedback also failed:', textError);
      await convRef.update({ feedbackSent: false });
      return { sent: false, method: 'none' };
    }
  }
}

export async function saveFeedbackRating(
  conversationId: string,
  rating: number,
  ratingLabel: string
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();

  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  await convRef.update({ feedbackRating: rating, feedbackLabel: ratingLabel, feedbackAt: now, updatedAt: now });

  // Auto-tag «مقيّمة/rated» once the client rates — this was a filter chip with no
  // writer anywhere (a permanently-empty filter). Additive so it never clobbers tags.
  try {
    const { addConversationTags } = await import('./conversations');
    await addConversationTags(conversationId, ['rated']);
  } catch { /* non-fatal */ }

  // ── رأي العميل بيغلب تقييم الـAI (قرار المالك، أغسطس 2026) ──────────────────
  // بنكتبه على مستند التقييم نفسه (`conversation_quality`) مش على المحادثة بس،
  // لأن حسبة المرتب بتقرا من هناك — المحادثة بتحمل آخر حالة، ومستند التقييم
  // بيحمل مين كان ماسكها وقت التقييم. من غير الكتابة دي كان تقييم العميل يظهر
  // في الإنبوكس ومايأثرش على مليم.
  //
  // بنحدّث **كل** مستندات التقييم للمحادثة دي: عادةً واحد، وأكتر من واحد معناه
  // إن المحادثة اتقيّمت مرتين (تحويل بين مودريتورين مثلاً) — ووقتها رأي العميل
  // ينطبق على الاتنين، وهو أعدل من إننا نختار واحد عشوائي.
  try {
    const qcSnap = await db.collection('conversation_quality')
      .where('conversationId', '==', conversationId)
      .get();
    await Promise.all(qcSnap.docs.map((d) => d.ref.update({
      clientRating: rating,
      clientRatingAt: now,
    })));
    if (qcSnap.empty) {
      // لسه ما اتقيّمتش بالـAI. الكرون بيقيّمها بعدين وبيقرا `feedbackRating` من
      // المحادثة، فالرأي مش بيضيع — بس نسجّل الحالة عشان تبان لو تكررت.
      console.log(`[feedback] ${conversationId} rated by client before AI QC ran`);
    }
  } catch (e) {
    console.error('[feedback] failed to propagate client rating to QC docs', e);
  }

  const convSnap = await convRef.get();
  const conv = convSnap.data();
  await db.collection('whatsapp_feedback').add({
    conversationId,
    clientId: conv?.clientId || null,
    clientName: conv?.clientName || '',
    clientPhone: conv?.clientPhone || '',
    assignedModerator: conv?.assignedModerator || null,
    assignedModeratorName: conv?.assignedModeratorName || null,
    rating,
    ratingLabel,
    createdAt: now,
  });

  if (conv?.clientPhone) {
    const rawDigits = conv.clientPhone.replace(/[^0-9]/g, '');
    const phoneVariations = new Set<string>();
    phoneVariations.add(rawDigits);
    phoneVariations.add(`+${rawDigits}`);
    if (rawDigits.startsWith('0')) phoneVariations.add(rawDigits.substring(1));
    if (rawDigits.length > 10) {
      const local = rawDigits.substring(rawDigits.length - 10);
      phoneVariations.add(local);
      phoneVariations.add(`0${local}`);
    }
    const variations = Array.from(phoneVariations).slice(0, 10);

    let matched = false;
    for (const field of ['clientPhone', 'clientWhatsapp'] as const) {
      if (matched) break;
      const tasksSnap = await db.collection('tasks')
        .where('status', '==', 'done')
        .where(field, 'in', variations)
        .orderBy('updatedAt', 'desc')
        .limit(1)
        .get();

      if (!tasksSnap.empty) {
        const taskDoc = tasksSnap.docs[0];
        const taskData = taskDoc.data();
        if (!taskData.clientFeedback?.rating) {
          await taskDoc.ref.update({
            clientFeedback: { rating, comment: ratingLabel, createdAt: now },
            updatedAt: now,
          });
        }
        matched = true;
      }
    }
  }
}
