import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { assignConversation } from './assign';
import { assignmentLogFields, type AssignmentReason } from './assignment-log';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb, normalizePhone, stripPlus, Timestamp } from './db';
import type { WhatsAppConversationStatus } from '../types';

export async function getConversations(filters?: {
  status?: WhatsAppConversationStatus;
  assignedModerator?: string;
  limit?: number;
}): Promise<Record<string, unknown>[]> {
  const db = getDb();
  let q = db.collection('whatsapp_conversations').orderBy('lastMessageAt', 'desc');

  if (filters?.status) {
    q = q.where('status', '==', filters.status) as typeof q;
  }
  if (filters?.assignedModerator) {
    q = q.where('assignedModerator', '==', filters.assignedModerator) as typeof q;
  }
  if (filters?.limit) {
    q = q.limit(filters.limit);
  }

  const snap = await q.get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function getConversationMessages(
  conversationId: string,
  limit = 50,
  before?: ReturnType<typeof Timestamp.now>
): Promise<Record<string, unknown>[]> {
  const db = getDb();
  let q = db.collection('whatsapp_messages')
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'asc');

  if (before) {
    q = q.where('timestamp', '<', before) as typeof q;
  }

  q = q.limitToLast(limit);
  const snap = await q.get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function markConversationRead(conversationId: string, collection = 'whatsapp_conversations'): Promise<void> {
  const db = getDb();
  await db.collection(collection).doc(conversationId).update({
    unreadCount: 0,
    updatedAt: Timestamp.now(),
  });
}

/**
 * The fields every "give this conversation to a person" write must set. Exported so
 * transactional assignment paths (escalation, AI hand-back) write exactly the same
 * thing as assignModerator instead of a drifting copy.
 */
export function moderatorAssignmentFields(moderatorId: string, moderatorName: string, reason: AssignmentReason = 'other', by?: string | null): Record<string, unknown> {
  return {
    ...assignmentLogFields(moderatorId, reason, by),
    assignedModerator: moderatorId,
    assignedModeratorName: moderatorName,
    // Handing a conversation to a person means the AI no longer owns it. Every caller
    // of this function is "give this to a human", and the AI's send gate keys on
    // assignedToAi — leaving it true let the bot keep replying on top of the moderator
    // it was just handed to. Setting it here fixes every assignment path at once.
    assignedToAi: false,
    // ── تنضيف أعلام التغطية مع تغيير الملكية ───────────────────────────────
    // المحادثة بقى ليها صاحب جديد، فأي «انتظار» أو «تغطية» قديمة انتهت. من
    // غير المسح ده كان بيحصل حاجتين:
    //   · `needsCoverage: true` بيفضل، فالمحادثة تفضل ظاهرة **لكل** المودريتورز
    //     رغم إنها اتوزّعت لواحد بعينه — يعني الحصرية بتتسرّب بالصمت.
    //   · `coveredBy` بيفضل، فاللي غطّاها قبل كده يفضل شايفها للأبد حتى بعد ما
    //     بقت ملك حد تاني.
    needsCoverage: false,
    coverageSince: null,
    coveredBy: [],
    updatedAt: Timestamp.now(),
  };
}

/** The fields for handing a conversation to the AI (coverage cleared like a human hand-off). */
export function aiAssignmentFields(reason: AssignmentReason = 'ai_takeover', by?: string | null): Record<string, unknown> {
  return {
    assignedToAi: true,
    ...assignmentLogFields('AI', reason, by),
    assignedModerator: 'AI',
    assignedModeratorName: 'AI',
    needsCoverage: false,
    coverageSince: null,
    coveredBy: [],
    updatedAt: Timestamp.now(),
  };
}

export async function assignModerator(
  conversationId: string,
  moderatorId: string,
  moderatorName: string,
  // The PromptMaster official line keeps its threads in sales_whatsapp_conversations
  // and follows the exact same ownership rules (official-line.ts).
  collection = 'whatsapp_conversations',
  reason: AssignmentReason = 'other',
  by?: string | null,
  transferLock = false,
): Promise<void> {
  const db = getDb();
  const result = await db.runTransaction(async tx => {
    const ref = db.collection(collection).doc(conversationId);
    const current = (await tx.get(ref)).data() || {};
    const result = await assignConversation(db, { collection, conversationId, to: moderatorId, name: moderatorName, reason, by, transferLock, transaction: tx });
    const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = moderatorAssignmentFields(moderatorId, moderatorName, reason, by);
    if (result.changed) tx.update(ref, {
      ...facts,
      ...result.ownershipFields,
      ...(transferLock && current.ownerLocked === true && result.changed ? {
        ownerModerator: moderatorId, ownerModeratorName: moderatorName,
        ownerLockedAt: Timestamp.now(), ownerLockedReason: 'transfer',
      } : {}),
    });
    return result;
  });
  if (!result.changed) throw new Error(result.reason);
}

export async function assignToAi(
  conversationId: string,
  collection = 'whatsapp_conversations',
): Promise<void> {
  const db = getDb();
  const result = await db.runTransaction(async tx => {
    const result = await assignConversation(db, { collection, conversationId, to: 'AI', reason: 'ai_takeover', transaction: tx });
    const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = aiAssignmentFields();
    if (result.changed) tx.update(db.collection(collection).doc(conversationId), { ...facts, ...result.ownershipFields });
    return result;
  });
  if (!result.changed) throw new Error(result.reason);
}

export async function setConversationAiPaused(conversationId: string, paused: boolean, collection = 'whatsapp_conversations'): Promise<void> {
  const db = getDb();
  await db.collection(collection).doc(conversationId).update({
    aiPaused: paused,
    updatedAt: Timestamp.now(),
  });
}

export async function isConversationAiPaused(conversationId: string): Promise<boolean> {
  const db = getDb();
  const snap = await db.collection('whatsapp_conversations').doc(conversationId).get();
  return snap.exists ? (snap.data()?.aiPaused === true) : false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getConversation(conversationId: string, collection = 'whatsapp_conversations', db = getDb()): Promise<any | null> {
  const doc = await db.collection(collection).doc(conversationId).get();
  return doc.exists ? { id: doc.id, ...doc.data() } : null;
}

export async function updateConversationTags(conversationId: string, tags: string[], collection = 'whatsapp_conversations'): Promise<void> {
  const db = getDb();
  await db.collection(collection).doc(conversationId).update({
    tags,
    updatedAt: Timestamp.now(),
  });
}

// Additive tag mutation — used by AUTOMATION (auto-taggers, pipelines) so a single
// tag can be added/removed without clobbering the moderator's manually-set array the
// way updateConversationTags (full overwrite) does. Collection-aware so it works on
// every channel (whatsapp_/sales_whatsapp_/messenger_/gateway_conversations). Uses
// set+merge so it's safe even when the doc has no `tags` field yet (e.g. gateway).
export async function addConversationTags(
  conversationId: string,
  tags: string[],
  collection = 'whatsapp_conversations'
): Promise<void> {
  const clean = tags.filter(Boolean);
  if (!clean.length) return;
  const db = getDb();
  await db.collection(collection).doc(conversationId).set(
    { tags: FieldValue.arrayUnion(...clean), updatedAt: Timestamp.now() },
    { merge: true }
  );
}

export async function updateConversationStatus(
  conversationId: string,
  status: 'active' | 'waiting' | 'resolved',
  collection = 'whatsapp_conversations',
): Promise<void> {
  const db = getDb();
  await db.collection(collection).doc(conversationId).update({
    status,
    updatedAt: Timestamp.now(),
  });
}

// Collection-aware + set/merge: a gateway conversationId (session__phone) does NOT
// exist in whatsapp_conversations, so the old .update() there threw NOT_FOUND and
// (via getClientForConversation → sendConversationPurchase) silently skipped the
// Facebook Purchase for any gateway sale whose customer is a known `clients` doc.
export async function linkToClient(
  conversationId: string,
  clientId: string,
  collection = 'whatsapp_conversations'
): Promise<void> {
  const db = getDb();
  await db.collection(collection).doc(conversationId).set(
    { clientId, updatedAt: Timestamp.now() },
    { merge: true }
  );
}

export async function findClientByPhone(phone: string): Promise<string | null> {
  const db = getDb();
  const normalized = normalizePhone(phone);
  const stripped = stripPlus(phone);

  const q1 = db.collection('clients').where('phone', '==', normalized).limit(1);
  const snap1 = await q1.get();
  if (!snap1.empty) return snap1.docs[0].id;

  const q2 = db.collection('clients').where('phone', '==', stripped).limit(1);
  const snap2 = await q2.get();
  if (!snap2.empty) return snap2.docs[0].id;

  // Clients/tasks are often stored in Egyptian local format (0XXXXXXXXXX)
  // while conversations use 20XXXXXXXXXX / +20… — try the local form too,
  // otherwise the conversation↔client join silently fails.
  const digits = normalized.replace(/\D/g, '');
  const local = '0' + digits.slice(-10);
  if (local !== normalized && local !== stripped && local.length === 11) {
    const q3 = db.collection('clients').where('phone', '==', local).limit(1);
    const snap3 = await q3.get();
    if (!snap3.empty) return snap3.docs[0].id;
  }

  return null;
}

export async function getWhatsAppStats(): Promise<{ conversationCount: number; messageCount: number }> {
  const db = getDb();
  const [convSnap, msgSnap] = await Promise.all([
    db.collection('whatsapp_conversations').count().get(),
    db.collection('whatsapp_messages').count().get(),
  ]);
  return {
    conversationCount: convSnap.data().count,
    messageCount: msgSnap.data().count,
  };
}

// ====== Internal Notes ======

export async function getConversationNotes(conversationId: string, conversationsCollection = 'whatsapp_conversations') {
  const db = getDb();
  const snapshot = await db
    .collection(`${conversationsCollection}/${conversationId}/notes`)
    .orderBy('createdAt', 'desc')
    .limit(50)
    .get();
  // «Deleted» notes stay stored (owner rule, Oct 2026) — they just stop showing.
  return snapshot.docs.filter(doc => !doc.data().deletedAt).map(doc => ({ id: doc.id, ...doc.data() }));
}

export async function addConversationNote(
  conversationId: string,
  text: string,
  createdBy: string,
  createdByName: string,
  conversationsCollection = 'whatsapp_conversations'
) {
  const db = getDb();
  const ref = await db.collection(`${conversationsCollection}/${conversationId}/notes`).add({
    text,
    createdBy,
    createdByName,
    createdAt: Timestamp.now(),
    isPinned: false,
  });
  return ref.id;
}

/** Hides a note (soft delete) — it is kept with who removed it and when; nothing is deleted. */
export async function deleteConversationNote(
  conversationId: string,
  noteId: string,
  conversationsCollection = 'whatsapp_conversations',
  deletedBy: string | null = null,
) {
  const db = getDb();
  await db.doc(`${conversationsCollection}/${conversationId}/notes/${noteId}`).update({
    deletedAt: Timestamp.now(),
    deletedBy,
  });
}

/**
 * قفل ملكية المحادثة على المودريتور اللي باع (سياسة الحصرية، أغسطس 2026).
 *
 * المصدر **الوحيد** للقفل. فيه تلات مسارات بتعمل بيع — التسجيل اليدوي
 * (`register-sale`)، وفتح الفانل (`funnel/unlock-core`)، وبيع الليل
 * (`night-sale`) — وأول نسخة قفلت المسار اليدوي بس، فالعملاء اللي اشتروا
 * أوتوماتيك (وده الليل كله والفانل) مكانش ليهم حصرية أصلاً.
 *
 * `ownerUid` اختياري لأن الفانل بيحمل **اسم** المؤكِّد مش uid. لما ما يبقاش
 * موجود بناخد صاحب المحادثة الحالي — وهو الشخص الصح فعلاً: هو اللي كان ماسك
 * العميل لحد ما دفع.
 *
 * ما بيقفلش على 'AI' ولا على محادثة بلا صاحب: بيع الليل الأوتوماتيكي مالوش
 * بايع بشري، وقفله على الـAI كان هيمنع شيفت الصبح من إنه يلقط العميل — وهو
 * بالظبط اللي المفروض يستلمه.
 */
export async function lockConversationOwnership(params: {
  conversationId: string;
  ownerUid?: string | null;
  ownerName?: string | null;
  reason: 'sale' | 'funnel' | 'night-sale' | 'transfer';
  conversationsCollection?: string;
}): Promise<{ locked: boolean; ownerUid?: string; reason?: string }> {
  const db = getDb();
  const col = params.conversationsCollection || 'whatsapp_conversations';
  const ref = db.collection(col).doc(params.conversationId);

  let uid = (params.ownerUid || '').trim();
  let name = params.ownerName || null;

  // ⚠️ المحادثة **لازم** تكون موجودة — الفحص ده كان جوّه `if (!uid)` بس.
  //
  // اللي حصل على الإنتاج: بيع اتسجّل على محادثة بوابة (`gateway_conversations`)
  // من غير تمرير المجموعة، فالدالة راحت على `whatsapp_conversations`، ولأن
  // `ownerUid` كان موجود عدّت الفحص على طول و`set(..., {merge:true})` **خلقت
  // مستند وهمي** بمعرّف محادثة بوابة في المجموعة الغلط. النتيجة: المحادثة
  // الحقيقية عمرها ما اتقفلت، الشارة فضلت «جديد»، وفي المجموعة صف زبالة.
  const snap = await ref.get();
  if (!snap.exists) {
    console.error(`[lockOwnership] المحادثة ${gatewayLogRef(params.conversationId)} مش موجودة في ${col} — مفيش قفل`);
    return { locked: false, reason: 'no-conversation' };
  }

  if (!uid) {
    const d = snap.data() || {};
    const assigned = (d.assignedModerator as string | undefined) || '';
    if (!assigned || assigned === 'AI') return { locked: false, reason: 'no-human-owner' };
    uid = assigned;
    name = name || (d.assignedModeratorName as string | undefined) || null;
  }

  const assigned = await (async () => {
    const assignmentDb = db;
    const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: col, conversationId: params.conversationId, to: uid, name, reason: 'sale_lock', expectedOwner: (snap.data()?.assignedModerator as string) || null };
    return assignmentDb.runTransaction(async tx => {
      const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
      const currentSnap = await tx.get(assignmentRef);
      const callerPatch: Record<string, unknown> = {
        ownerModerator: uid,
        ownerModeratorName: name,
        ownerLocked: true,
        ownerLockedAt: Timestamp.now(),
        ownerLockedReason: params.reason,

        // المحادثة بقت لبني آدم — الـAI ما يكملش رد فوقه.
        // القفل بيبدأ نضيف: أي انتظار قديم اتقفل بالبيع نفسه.
        needsCoverage: false,
        coverageSince: null,
        // وأي تغطية قديمة بتنتهي بالبيع كمان. من غير السطر ده، زميل غطّى المحادثة
        // **قبل** البيع كان بيفضل شايفها بعد البيع للأبد — وده يناقض «الحصرية
        // المطلقة بعد الشراء» اللي المالك طلبها بالنص.
        coveredBy: [],
        updatedAt: Timestamp.now(),
      };
      const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
      const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
      if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
      return result;
    });
  })();
  if (!assigned.changed) return { locked: false, reason: assigned.reason };

  return { locked: true, ownerUid: uid };
}
