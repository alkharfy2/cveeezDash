// مصدر بيانات بورد متابعة العملاء — بيقرا **المحادثات** مش مجموعة `leads`.
//
// مجموعة `leads` اتشالت (أغسطس 2026). السبب الكامل بالأرقام في ترويسة
// `src/lib/whatsapp/pipeline-stage.ts`. الملخص: 86% من العملاء عمرهم ما دخلوا
// البورد، و89% من اللي دخلوا مكانش ليهم مودريتور.
//
// ── ليه قراءة مرة واحدة مش listener حي ───────────────────────────────────────
// مستند المحادثة بيتكتب **~9 مرات لكل رسالة واردة** (موثّق في
// `src/app/dashboard/whatsapp/page.tsx`). بورد مشترك على المحادثات بـonSnapshot
// كان هيعيد الحساب والرسم 9 مرات لكل رسالة على كل الكروت. البورد أداة تخطيط
// مش شاشة مباشرة — قراءة واحدة وزرار تحديث أنضف وأرخص.
//
// ── ليه نافذة زمنية ──────────────────────────────────────────────────────────
// `lastMessageAt >= 14 يوم` = **191 محادثة** على بيانات الإنتاج، مقابل 1,423
// lead كان البورد القديم بيقراهم **كلهم بلا limit وبلا فهرس**. والاستعلام ده
// بيستخدم الفهرس المفرد التلقائي — مفيش فهرس مركّب لازم يتنشر، وده مهم في
// مشروع فهارس بتتنسى فيه.
import {
  collection, query, where, orderBy, limit, getDocs, doc, updateDoc,
  serverTimestamp, Timestamp, type Firestore,
} from 'firebase/firestore';
import {
  pipelineStage, BOARD_WINDOW_DAYS, type PipelineStage,
} from './whatsapp/pipeline-stage';

const CONVERSATIONS = 'whatsapp_conversations';

/** سقف صلب — لو النشاط اتضاعف فجأة، البورد ما يجيبش الدنيا كلها. */
const HARD_LIMIT = 500;

/** الشكل اللي البورد بيرسمه. مستقل عن شكل مستند Firestore عن قصد. */
export interface BoardCard {
  id: string;                 // = conversationId
  clientName: string;
  clientPhone: string;
  stage: PipelineStage;
  /** المرحلة دي جاية من حكم بني آدم؟ (بتتعرض كعلامة على الكارت) */
  isOverridden: boolean;
  assignedModerator: string;
  assignedModeratorName: string;
  lastMessageAt: Timestamp | null;
  lastMessage: string;
  unreadCount: number;
  /** سبب الخسارة لو المودريتور كتبه (اتنقل من الـleads القديمة في الترحيل). */
  lostReason?: string;
  channel: string;
}

interface ConvDoc {
  clientName?: string;
  clientPhone?: string;
  assignedModerator?: string;
  assignedModeratorName?: string;
  lastMessageAt?: Timestamp;
  lastMessage?: string;
  unreadCount?: number;
  lostReason?: string;
  stageOverride?: PipelineStage | null;
  ownerLocked?: boolean;
  tags?: string[];
  optedOut?: boolean;
  hasReceivedQuote?: boolean;
  lastHumanReplyAt?: Timestamp;
  firstResponseAt?: Timestamp;
}

/**
 * كروت البورد للنافذة الافتراضية.
 *
 * `windowDays = 0` معناها **كل الوقت** — للمالك لما يعوز يراجع الأرشيف. بتقرا
 * حتى `HARD_LIMIT`، وبتترتب بالأحدث، فالتكلفة محدودة مهما كبرت المجموعة.
 */
export async function getBoardCards(
  firestore: Firestore,
  windowDays: number = BOARD_WINDOW_DAYS,
): Promise<BoardCard[]> {
  const base = collection(firestore, CONVERSATIONS);
  const q = windowDays > 0
    ? query(
        base,
        where('lastMessageAt', '>=', Timestamp.fromMillis(Date.now() - windowDays * 24 * 3600_000)),
        orderBy('lastMessageAt', 'desc'),
        limit(HARD_LIMIT),
      )
    : query(base, orderBy('lastMessageAt', 'desc'), limit(HARD_LIMIT));

  const snap = await getDocs(q);
  const now = Date.now();

  return snap.docs.map((d) => {
    const c = d.data() as ConvDoc;
    return {
      id: d.id,
      clientName: c.clientName || 'بدون اسم',
      clientPhone: c.clientPhone || d.id,
      stage: pipelineStage(c, now),
      isOverridden: !!c.stageOverride,
      assignedModerator: c.assignedModerator || '',
      assignedModeratorName: c.assignedModeratorName || '',
      lastMessageAt: c.lastMessageAt ?? null,
      lastMessage: c.lastMessage || '',
      unreadCount: c.unreadCount || 0,
      lostReason: c.lostReason,
      channel: 'cveeez',
    };
  });
}

/**
 * نقل كارت لعمود تاني = **تعديل يدوي** على المحادثة.
 *
 * بيكتب `stageOverride` مش `stage`: الاشتقاق بيفضل شغال تحته، والتعديل بيغلبه.
 * الفرق مهم — لو كتبنا `stage` مباشرة، عميل المودريتور نقله لـ«يفكر» وبعدين
 * اشترى فعلاً كان هيفضل «يفكر» للأبد ويكدب على معدل التحويل.
 *
 * ⚠️ استثناء: نقل لـ«تم البيع» **مش** بيتقبل من هنا. البيع بيتسجّل من نافذة
 * «سجّل بيع» عشان يتكتب في `sales` وتتبعت لميتا ويتقفل على البايع. تعليم
 * كارت «تم البيع» بالسحب كان هيخلي رقم البورد يفرق عن رقم المحاسبة.
 */
export async function setStageOverride(
  firestore: Firestore,
  conversationId: string,
  stage: PipelineStage,
  opts?: { lostReason?: string; byName?: string },
): Promise<void> {
  if (stage === 'sold') {
    throw new Error('البيع بيتسجّل من نافذة «سجّل بيع» مش من البورد');
  }
  const patch: Record<string, unknown> = {
    stageOverride: stage,
    stageOverrideAt: serverTimestamp(),
    stageOverrideBy: opts?.byName || null,
    updatedAt: serverTimestamp(),
  };
  // سبب الخسارة بيتمسح لما الكارت يخرج من «خسارة» — سبب قديم على عميل رجع
  // للمحادثة بيبقى تضليل مباشر للمودريتور اللي هيفتحه.
  patch.lostReason = stage === 'lost' ? (opts?.lostReason || null) : null;
  await updateDoc(doc(firestore, CONVERSATIONS, conversationId), patch);
}

/** شيل التعديل اليدوي — المحادثة ترجع للاشتقاق التلقائي. */
export async function clearStageOverride(
  firestore: Firestore,
  conversationId: string,
): Promise<void> {
  await updateDoc(doc(firestore, CONVERSATIONS, conversationId), {
    stageOverride: null,
    stageOverrideAt: null,
    stageOverrideBy: null,
    updatedAt: serverTimestamp(),
  });
}

export interface BoardStats {
  total: number;
  byStage: Record<PipelineStage, number>;
  /** معدل التحويل الحقيقي = المبيعات ÷ كل المحادثات في النافذة. */
  conversionRate: number;
}

/**
 * إحصائيات النافذة المعروضة.
 *
 * ⚠️ الرقم ده **أقل بكتير** من الـ«31%» اللي كان بيتعرض قبل كده. القديم كان
 * 435÷1,423 والمقام كان ناقص 86% من العملاء. ده مش تدهور — ده أول مرة الرقم
 * يتحسب على مقام حقيقي.
 */
export function computeBoardStats(cards: BoardCard[]): BoardStats {
  const byStage: Record<PipelineStage, number> = {
    new: 0, in_conversation: 0, thinking: 0, sold: 0, lost: 0,
  };
  for (const c of cards) byStage[c.stage]++;
  return {
    total: cards.length,
    byStage,
    conversionRate: cards.length > 0 ? (byStage.sold / cards.length) * 100 : 0,
  };
}
