import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { getFirestore, Timestamp, Firestore } from 'firebase-admin/firestore';
import type { EscalationReason, EscalationStatus } from './types';
import { canAccessBrand } from './whatsapp/brand-access';

let app: App;
let db: Firestore;

function getDb(): Firestore {
  if (db) return db;

  if (getApps().length > 0) {
    app = getApps()[0];
    db = getFirestore(app);
    return db;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    try {
      const serviceAccount = JSON.parse(serviceAccountJson);
      app = initializeApp({ credential: cert(serviceAccount) });
      db = getFirestore(app);
      return db;
    } catch (error) {
      console.error('Failed to parse FIREBASE_SERVICE_ACCOUNT:', error);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('Firebase Admin credentials not configured');
  }

  if (privateKey.includes('\\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  app = initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
  db = getFirestore(app);
  return db;
}

/**
 * Create a new escalation and auto-assign to least-loaded moderator.
 */
export async function createEscalation(data: {
  conversationId: string;
  reason: EscalationReason;
  reasonDetails: string;
  aiSummary: string;
  clientPhone: string;
  clientName?: string;
  brand?: string; // restrict escalation assignment to moderators allowed on this brand (Phase-6)
}): Promise<string> {
  const firestore = getDb();
  const now = Timestamp.now();

  // Find best moderator using same logic as whatsapp-firestore
  const moderator = await getSmartModerator(data.brand);

  const escalationData: Record<string, unknown> = {
    conversationId: data.conversationId,
    reason: data.reason,
    reasonDetails: data.reasonDetails,
    aiSummary: data.aiSummary,
    clientPhone: data.clientPhone,
    clientName: data.clientName || null,
    status: moderator ? 'assigned' : 'pending',
    assignedModerator: moderator?.id || null,
    assignedModeratorName: moderator?.name || null,
    assignedAt: moderator ? now : null,
    createdAt: now,
  };

  const docRef = await firestore.collection('escalations').add(escalationData);

  // Update conversation: mark escalated, STOP AI, assign to the chosen moderator (by name)
  try {
    const updateData: Record<string, unknown> = {
      escalated: true,
      escalationId: docRef.id,
      escalationReason: data.reason,
      // CRITICAL: the AI's 24h stale-escalation auto-resume reads `escalatedAt`. This write was
      // missing, so escAtMs was 0, the resume branch never fired, and every escalation raised
      // through THIS function (toxicity, PII, funnel stall, funnel interrupt) muted the AI on that
      // conversation FOREVER unless a human opened it. With the AI running the night shift alone
      // those conversations would silently pile up. Only the keyword path set this before.
      escalatedAt: now,
      assignedToAi: false, // CRITICAL: stop AI from replying after escalation
      // An escalation means a customer needs a HUMAN now, so put it in front of
      // everyone currently on shift rather than only its assignee. Without this the
      // thread is visible only through where(assignedModerator in [uid,'AI']) — and
      // an escalation raised at night assigns nobody (or, before the fix below, an
      // off-shift moderator who is asleep), so it reached no one at all. Cleared by
      // the first human reply.
      needsCoverage: true,
      coverageSince: now,
      updatedAt: now,
    };
    if (moderator) {
      updateData.assignedModerator = moderator.id;
      updateData.assignedModeratorName = moderator.name;
    }
    await firestore.collection('whatsapp_conversations').doc(data.conversationId).update(updateData);
  } catch (err) {
    console.error('Failed to update conversation escalation flag:', err);
  }

  // Auto-tag the conversation so an escalation is visible in the inbox category
  // filter + row color: vip_client→vip, high_value→sales, everything else = needs
  // a human = support. Additive (arrayUnion) so it never clobbers manual tags.
  try {
    const escTag = data.reason === 'vip_client' ? 'vip'
      : data.reason === 'high_value' ? 'sales'
      : 'support';
    const { addConversationTags } = await import('@/lib/whatsapp/conversations');
    await addConversationTags(data.conversationId, [escTag]);
  } catch { /* non-fatal */ }

  // Send notification to assigned moderator
  if (moderator) {
    const reasonLabels: Record<EscalationReason, string> = {
      negative_sentiment: 'العميل غير راضٍ',
      complex_question: 'سؤال معقد',
      payment_issue: 'مشكلة في الدفع',
      explicit_request: 'العميل طلب التحدث مع شخص',
      long_conversation: 'محادثة طويلة بدون نتيجة',
      high_value: 'مبلغ كبير',
      vip_client: 'عميل VIP',
      unknown_service: 'طلب خدمة غير متوفرة',
      too_many_revisions: 'طلب تعديلات كتير — محتاج تدخل بشري',
      funnel_stalled: 'العميل واقف في نفس خطوة الفلو',
    };

    await firestore.collection('notifications').add({
      userId: moderator.id,
      title: '🚨 محادثة تحتاج تدخلك',
      message: `سبب التصعيد: ${reasonLabels[data.reason]}\nالعميل: ${data.clientName || data.clientPhone}\n${data.reasonDetails}`,
      type: 'escalation',
      link: `/dashboard/whatsapp?conversation=${data.conversationId}`,
      isRead: false,
      createdAt: now,
    });
  }

  // Also notify admins if no moderator available
  if (!moderator) {
    const adminSnap = await firestore.collection('users')
      .where('role', '==', 'admin')
      .limit(3)
      .get();

    for (const adminDoc of adminSnap.docs) {
      await firestore.collection('notifications').add({
        userId: adminDoc.id,
        title: '⚠️ تصعيد بدون خدمة عملاء متاحة',
        message: `محادثة ${data.conversationId} تحتاج تدخل بشري — مفيش خدمة عملاء أونلاين حالياً.\nالعميل: ${data.clientName || data.clientPhone}`,
        type: 'escalation',
        link: `/dashboard/whatsapp?conversation=${data.conversationId}`,
        isRead: false,
        createdAt: now,
      });
    }
  }

  return docRef.id;
}

/**
 * Assign an escalation to a specific moderator.
 */
export async function assignEscalation(
  escalationId: string,
  moderatorId: string,
  moderatorName: string
): Promise<void> {
  const firestore = getDb();
  const now = Timestamp.now();

  await firestore.collection('escalations').doc(escalationId).update({
    assignedModerator: moderatorId,
    assignedModeratorName: moderatorName,
    status: 'assigned',
    assignedAt: now,
  });

  // Notify the moderator
  const escDoc = await firestore.collection('escalations').doc(escalationId).get();
  const escData = escDoc.data();

  await firestore.collection('notifications').add({
    userId: moderatorId,
    title: '🚨 تم تعيينك لمحادثة مصعّدة',
    message: `العميل: ${escData?.clientName || escData?.clientPhone || 'غير معروف'}\n${escData?.reasonDetails || ''}`,
    type: 'escalation',
    link: `/dashboard/whatsapp?conversation=${escData?.conversationId}`,
    isRead: false,
    createdAt: now,
  });
}

/**
 * Resolve an escalation.
 */
export async function resolveEscalation(
  escalationId: string,
  resolvedBy: string
): Promise<void> {
  const firestore = getDb();
  const now = Timestamp.now();

  await firestore.collection('escalations').doc(escalationId).update({
    status: 'resolved',
    resolvedAt: now,
    resolvedBy,
  });

  // Remove escalation flag from conversation
  const escDoc = await firestore.collection('escalations').doc(escalationId).get();
  const escData = escDoc.data();
  if (escData?.conversationId) {
    try {
      await firestore.collection('whatsapp_conversations').doc(escData.conversationId).update({
        escalated: false,
        updatedAt: now,
      });
    } catch { /* non-fatal */ }
  }
}

/**
 * Get pending escalations (unresolved).
 */
export async function getPendingEscalations(status?: EscalationStatus): Promise<Record<string, unknown>[]> {
  const firestore = getDb();
  let q = firestore.collection('escalations')
    .orderBy('createdAt', 'desc');

  if (status) {
    q = q.where('status', '==', status) as typeof q;
  } else {
    q = q.where('status', 'in', ['pending', 'assigned']) as typeof q;
  }

  const snap = await q.limit(50).get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

/**
 * Get the least-loaded moderator who is currently online.
 * Same logic as findBestModerator in whatsapp-firestore.ts.
 */
export async function getSmartModerator(brand?: string): Promise<{ id: string; name: string } | null> {
  const firestore = getDb();

  const usersSnap = await firestore.collection('users')
    .where('isActive', '==', true)
    .where('role', '==', 'moderator')
    .get();

  // Per-brand gate (Phase-6): only moderators allowed on `brand` are eligible (mirrors distribution.brandOk).
  const brandOk = (doc: FirebaseFirestore.QueryDocumentSnapshot): boolean =>
    !brand || canAccessBrand({ role: 'moderator', allowedBrands: doc.data().allowedBrands as string[] | undefined }, brand);

  // PRIORITY 1: on-shift moderators (regardless of online status)
  let moderators: { id: string; name: string }[] = [];
  try {
    const { getShiftConfig, getCurrentShiftSlot } = await import('./shift-service');
    const shiftConfig = await getShiftConfig();
    const { day, shift } = getCurrentShiftSlot(shiftConfig);
    if (shift) {
      moderators = usersSnap.docs
        .filter(doc => !doc.data().isTrainee)
      .filter(brandOk)
        .filter(doc => {
          const schedule = doc.data()?.shiftSchedule;
          return schedule?.[day]?.[shift] === true;
        })
        .map(doc => ({
          id: (doc.data().uid as string) || doc.id,
          name: doc.data().name as string,
        }));
    }
  } catch { /* fall through to online-only */ }

  // NO off-shift fallback. There used to be two — "anyone seen in the last 10 minutes"
  // and then "any active moderator at all, even offline and off shift" — and they were
  // the last surviving copies of the leak that was removed from distribution.ts. They
  // fired on every safety escalation, i.e. precisely when a customer was upset or had
  // asked for a human, and handed the thread to someone asleep and off duty. Returning
  // null instead leaves the conversation unassigned; createEscalation stamps
  // needsCoverage, so everyone actually on shift sees it.
  if (moderators.length === 0) return null;

  // Count active conversations per moderator
  const activeConvsSnap = await firestore.collection('whatsapp_conversations')
    .where('status', '==', 'active')
    .get();

  const convCount: Record<string, number> = {};
  activeConvsSnap.docs.forEach(doc => {
    const assignedId = doc.data().assignedModerator;
    if (assignedId) {
      convCount[assignedId] = (convCount[assignedId] || 0) + 1;
    }
  });

  // Also count pending escalations per moderator
  const pendingEscSnap = await firestore.collection('escalations')
    .where('status', 'in', ['pending', 'assigned'])
    .get();

  pendingEscSnap.docs.forEach(doc => {
    const assignedId = doc.data().assignedModerator;
    if (assignedId) {
      convCount[assignedId] = (convCount[assignedId] || 0) + 1;
    }
  });

  // Pick moderator with lowest load
  const scored = moderators
    .map(m => ({ ...m, load: convCount[m.id] || 0 }))
    .sort((a, b) => a.load - b.load);

  return scored[0] || null;
}

/**
 * Detect if a message should trigger escalation based on rules.
 * Returns escalation reason or null if no escalation needed.
 */
/** AI replies allowed before "long conversation" kicks in (when NO funnel is running). */
const LONG_CONVERSATION_AI_REPLIES = 5;
/** AI replies allowed while STUCK on one funnel step before we call it stalled. */
const FUNNEL_STALL_REPLIES = 4;
/** Revision requests allowed before a human takes over (owner decision: > 3). */
const MAX_REVISION_REQUESTS = 3;

/**
 * Minimal structural view of `conversation.funnelState` — kept local so this
 * module doesn't depend on the funnel engine (which imports escalation itself).
 */
export interface FunnelProgressSignal {
  /** A flow is running and has not completed. */
  active: boolean;
  /** AI replies sent while sitting on the SAME step. */
  repliesOnCurrentStep: number;
}

export async function detectEscalation(params: {
  conversationId: string;
  messageText: string;
  clientPhone: string;
  aiSuggestedAction?: string;
  aiMessageCount?: number;
  /**
   * Live funnel position. When a flow is actively advancing, the raw
   * "> 5 AI replies" heuristic is WRONG — a data-collection flow legitimately
   * runs 10-15 messages, so that rule would escalate literally every
   * conversation the moment the funnel shipped. Instead we escalate on the
   * thing that actually signals trouble: the flow stopped moving.
   */
  funnel?: FunnelProgressSignal;
  /** Revision requests recorded on the conversation so far. */
  revisionRequests?: number;
}): Promise<{ reason: EscalationReason; details: string } | null> {
  const {
    conversationId, messageText, clientPhone, aiSuggestedAction,
    aiMessageCount, funnel, revisionRequests,
  } = params;

  // 1. AI already suggested escalation
  if (aiSuggestedAction === 'escalate') {
    return {
      reason: 'complex_question',
      details: 'الذكاء الاصطناعي قرر أن المحادثة تحتاج تدخل بشري',
    };
  }

  const text = messageText.toLowerCase().trim();

  // 2. Explicit request to talk to a human
  const humanKeywords = [
    'عايز اكلم حد', 'عايز أكلم حد', 'عاوز اكلم حد',
    'محتاج اكلم حد', 'محتاج أكلم حد',
    'عايز المدير', 'عاوز المدير',
    'كلمني حد', 'كلّمني حد',
    'ابعتلي حد', 'ابعتلي شخص',
    'مش عايز بوت', 'مش عايز روبوت',
    'want to speak', 'talk to someone', 'human agent',
  ];
  if (humanKeywords.some(kw => text.includes(kw))) {
    return {
      reason: 'explicit_request',
      details: `العميل طلب التحدث مع شخص: "${messageText.substring(0, 100)}"`,
    };
  }

  // 3. Negative sentiment detection
  const negativeKeywords = [
    'نصب', 'نصاب', 'نصابين', 'احتيال',
    'سرقة', 'سرقتوني', 'حرامية',
    'أسوأ', 'اسوء', 'وحشة', 'قرف',
    'شكوى', 'هشتكي', 'هبلغ',
    'فضيحة', 'هفضحكم',
    'رد فلوسي', 'فلوسي ارجعها', 'عايز فلوسي',
    'scam', 'fraud', 'worst',
  ];
  if (negativeKeywords.some(kw => text.includes(kw))) {
    return {
      reason: 'negative_sentiment',
      details: `العميل غاضب أو يشتكي: "${messageText.substring(0, 100)}"`,
    };
  }

  // 4. Payment issue keywords
  const paymentKeywords = [
    'حولت ومحدش رد', 'حولت الفلوس',
    'دفعت ومفيش',
    'اتخصمت مرتين', 'خصم مرتين',
    'الفلوس اتاخدت', 'الفلوس اتخصمت',
    'مشكلة في الدفع', 'مشكلة فالدفع',
    'payment issue', 'payment problem',
  ];
  if (paymentKeywords.some(kw => text.includes(kw))) {
    return {
      reason: 'payment_issue',
      details: `مشكلة في الدفع: "${messageText.substring(0, 100)}"`,
    };
  }

  // 5. Client keeps asking for revisions — they're looping with the AI (owner rule: > 3).
  if (revisionRequests && revisionRequests > MAX_REVISION_REQUESTS) {
    return {
      reason: 'too_many_revisions',
      details: `العميل طلب ${revisionRequests} تعديلات — لازم مشرف بشري يستلم`,
    };
  }

  // 6. Conversation going nowhere.
  //
  // Two different failure modes, and they need different thresholds:
  //   - No funnel running → the old heuristic holds: > 5 AI replies with no
  //     structured progress means the AI is going in circles.
  //   - Funnel running → message count is meaningless (collecting a CV is
  //     legitimately 10-15 messages). What matters is whether the flow ADVANCED.
  //     `repliesOnCurrentStep` only grows while stepId stays put, so a client
  //     dodging the same question 4 times escalates while a client answering
  //     each question never does.
  if (funnel?.active) {
    if (funnel.repliesOnCurrentStep >= FUNNEL_STALL_REPLIES) {
      return {
        reason: 'funnel_stalled',
        details: `الفلو واقف في نفس الخطوة بعد ${funnel.repliesOnCurrentStep} محاولات — محتاج تدخل بشري`,
      };
    }
  } else if (aiMessageCount && aiMessageCount > LONG_CONVERSATION_AI_REPLIES) {
    return {
      reason: 'long_conversation',
      details: `المحادثة فيها ${aiMessageCount} رد من الـ AI بدون تحويل — محتاجة تدخل بشري`,
    };
  }

  // 7. VIP client check
  try {
    const firestore = getDb();
    const normalizedPhone = clientPhone.startsWith('+') ? clientPhone : `+${clientPhone}`;
    const strippedPhone = clientPhone.replace('+', '');

    const clientSnap = await firestore.collection('clients')
      .where('phone', 'in', [normalizedPhone, strippedPhone, clientPhone])
      .limit(1)
      .get();

    if (!clientSnap.empty) {
      const clientData = clientSnap.docs[0].data();
      if (clientData.isVip || clientData.vip) {
        return {
          reason: 'vip_client',
          details: `عميل VIP: ${clientData.name || clientPhone}`,
        };
      }
    }
  } catch {
    // Non-fatal — VIP check failure shouldn't block
  }

  return null;
}

/**
 * Send escalation message to client via WhatsApp.
 */
export async function sendEscalationReplyToClient(clientPhone: string): Promise<void> {
  try {
    const { sendTextMessage } = await import('@/lib/whatsapp-api');
    const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');

    const msg = 'شكراً لتواصلك 🙏\nتم تحويلك لخدمة العملاء — هيردوا عليك خلال دقائق.\nلو محتاج أي حاجة تانية متترددش تكلمنا.';
    const waMessageId = await sendTextMessage(clientPhone, msg);
    await saveOutboundMessage({
      to: clientPhone,
      type: 'text',
      content: { text: msg },
      waMessageId,
      sentBy: 'escalation-system',
    });
  } catch (err) {
    console.error('Failed to send escalation reply to client:', err);
  }
}
