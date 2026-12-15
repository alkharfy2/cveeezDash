import { safeErrorDetail } from '@/lib/sanad/redact';
/**
 * ردود الحملات: تتبّع الرد، واحترام «قف».
 *
 * بيتنده من الويبهوك بعد ما الرسالة الواردة تتحفظ (جوّه `after()`) — فمفيش أي
 * تأخير على الرد بـ200 لـWAHA.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { isOptOutMessage } from '@/lib/whatsapp/opt-out';
import { normalizePhoneForConversationId } from './normalize';
import { bumpCampaignStats, CAMPAIGNS_COLLECTION, RECIPIENTS_SUBCOLLECTION } from './campaign-store';

/** بعدها الرد مايتحسبش على الحملة. */
const REPLY_ATTRIBUTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface CampaignReplyOutcome {
  /** الرد اتنسب لحملة. */
  attributed: boolean;
  /** العميل طلب إيقاف الرسايل. */
  optedOut: boolean;
  /** نص تأكيد قصير المفروض يتبعت للعميل (لو طلب الإيقاف). */
  confirmationText?: string;
}

/**
 * بيعالج رسالة واردة على محادثة بوابة من ناحية الحملات.
 *
 * بيعمل حاجتين:
 *  1. **نسب الرد للحملة** — عشان نعرف أنهي عرض جاب ردود فعلاً.
 *  2. **يحترم «قف»** — وده مش رفاهية: العميل اللي طلب يبطل ومكملناش هو اللي
 *     بيضغط «حظر/بلاغ»، وبلاغات المستخدمين هي أقوى إشارة حظر عند Meta. الامتناع
 *     بيتكتب في `broadcast_optouts` المشتركة عشان الحملات الرسمية تحترمه كمان.
 */
export async function handleCampaignInbound(params: {
  conversationId: string;
  text: string | null;
  inboundAtMs?: number;
}): Promise<CampaignReplyOutcome> {
  const { conversationId, text } = params;
  const db = getAdminDb();
  const out: CampaignReplyOutcome = { attributed: false, optedOut: false };

  // ── حارس تكلفة ──────────────────────────────────────────────────────────
  // الدالة دي بتتنده على **كل** رسالة واردة على البوابة. كشف «قف» دالة نقية
  // (مفيش قراءة)، فلو الرسالة مش طلب إيقاف **ومفيش أي حملة أصلاً**، مالوش لازمة
  // نقرا المحادثة. المشروع ده عدّى بأزمة تجاوز حصة قراءات، والقراءة الزيادة على
  // كل رسالة هي بالظبط النوع اللي بيتراكم من غير ما حد ياخد باله.
  const isOptOut = !!text && isOptOutMessage(text);
  if (!isOptOut && !(await anyCampaignExists())) return out;

  let conv: FirebaseFirestore.DocumentSnapshot;
  try {
    conv = await db.collection('gateway_conversations').doc(conversationId).get();
  } catch (e) {
    console.error('[campaign-replies] conversation read failed', safeErrorDetail(e));
    return out;
  }
  if (!conv.exists) return out;

  const data = conv.data() as {
    lastCampaign?: { id?: string; sentAt?: Timestamp };
    clientPhone?: string | null;
    clientName?: string | null;
    campaignOptOutInboundAtMs?: number;
  };
  const lc = data.lastCampaign;
  const sentMs = lc?.sentAt?.toMillis?.() ?? 0;
  const withinWindow = !!sentMs && Date.now() - sentMs < REPLY_ATTRIBUTION_MS;

  // ── «قف» ────────────────────────────────────────────────────────────────
  // الفحص ده بيشتغل على **أي** محادثة بوابة، مش بس اللي جاتلها حملة: العميل
  // اللي بيقول «وقف الرسايل» في أي وقت له نفس الحق.
  if (isOptOut) {
    out.optedOut = true;
    out.confirmationText = 'تمام، مش هنبعتلك رسايل تانية. وأي وقت تحتاجنا إحنا هنا 🌹';
    // save.ts already persisted this exact STOP atomically; never move its clock after a later inbound.
    if (params.inboundAtMs === undefined || (data.campaignOptOutInboundAtMs ?? -1) < params.inboundAtMs) {
      try {
        await conv.ref.set({ campaignOptedOut: true, campaignOptedOutAt: Timestamp.now() }, { merge: true });
      } catch (e) {
        console.error('[campaign-replies] conversation opt-out write failed', safeErrorDetail(e));
      }

      // القايمة المشتركة — مفهرسة بالرقم. محادثات الـlid اللي مالهاش رقم بتعتمد
      // على العلم اللي على المحادثة نفسها (فوق)، وهو كافي لأن بناء الجمهور بيقراه.
      const phone = normalizePhoneForConversationId(data.clientPhone);
      if (phone) {
        try {
          await db.collection('broadcast_optouts').doc(phone).set({
            id: phone,
            phone,
            clientName: data.clientName || null,
            optedOutAt: Timestamp.now(),
            source: 'gateway_campaign',
          }, { merge: true });
        } catch (e) {
          console.error('[campaign-replies] optout list write failed', safeErrorDetail(e));
        }
      }

    }

    // ألغِ أي إرسال مستني ليه في الحملات الشغالة
    await cancelPendingForConversation(conversationId).catch((e) =>
      console.error('[campaign-replies] cancel pending failed', safeErrorDetail(e)));
  }

  // ── نسب الرد ────────────────────────────────────────────────────────────
  if (withinWindow && lc?.id) {
    try {
      let snap = await db
        .collection(CAMPAIGNS_COLLECTION).doc(lc.id)
        .collection(RECIPIENTS_SUBCOLLECTION)
        .where('conversationId', '==', conversationId)
        .limit(1)
        .get();

      // ⚠️ احتياطي بالرقم: في «الرسايل الأولى» بنبعت على `<رقم>@c.us` والرد بيرجع
      // من عنوان `@lid`، يعني مفتاح المحادثة اللي الرد فتحه **مش** المفتاح اللي
      // المستلم متسجّل بيه. من غير البحث ده كل ردود الرسايل الأولى كانت هتضيع من
      // الإحصائيات. شوف الشرح الكامل في `campaign-first-contact.ts`.
      if (snap.empty) {
        const phone = normalizePhoneForConversationId(data.clientPhone);
        if (phone) {
          snap = await db
            .collection(CAMPAIGNS_COLLECTION).doc(lc.id)
            .collection(RECIPIENTS_SUBCOLLECTION)
            .where('phone', '==', phone)
            .limit(1)
            .get();
        }
      }
      const doc = snap.docs[0];
      const rd = doc?.data() as { repliedAt?: unknown; stoppedAt?: unknown; numberLabel?: string; sessionAssigned?: string; status?: string } | undefined;
      const numberLabel = rd?.numberLabel || rd?.sessionAssigned || 'unknown';
      // بنعدّ الرد **مرة واحدة**: العميل اللي بيبعت 5 رسايل رد واحد مش خمسة.
      if (doc && rd && !rd.repliedAt) {
        await doc.ref.update({ repliedAt: Timestamp.now() });
        // `optedOut` بيتعدّ في `cancelPendingForConversation` بس — لو اتعدّ هنا
        // كمان، العميل الواحد كان هيتحسب مرتين والإحصائية تفضل غلط للأبد
        // (زيادات Firestore مالهاش رجعة).
        await bumpCampaignStats(lc.id, { replied: 1 }, { label: numberLabel, deltas: { replied: 1 } });
        out.attributed = true;
      }
      // «قف» من حد **وصلته** رسالة الحملة = رد فعل سلبي على الحملة نفسها، وده
      // اللي بيسبق البلاغ. بيتعدّ على الرقم اللي بعت (مرة واحدة) لمؤشر الخطر.
      if (isOptOut && doc && rd && rd.status === 'sent' && !rd.stoppedAt) {
        await doc.ref.update({ stoppedAt: Timestamp.now() });
        await bumpCampaignStats(lc.id, {}, { label: numberLabel, deltas: { stops: 1 } });
      }
    } catch (e) {
      console.error('[campaign-replies] attribution failed', safeErrorDetail(e));
    }
  }

  return out;
}

/**
 * فيه أي حملة في المجموعة أصلاً؟ (كاش 5 دقايق)
 *
 * قبل أول حملة، ده بيوفّر قراءة على كل رسالة واردة على البوابة. وبعد كده
 * بيتحوّل لقراءة واحدة كل 5 دقايق بدل واحدة لكل رسالة.
 */
const CAMPAIGN_EXISTS_TTL_MS = 5 * 60 * 1000;
let _campaignExistsCache: { at: number; value: boolean } | null = null;

async function anyCampaignExists(): Promise<boolean> {
  if (_campaignExistsCache && Date.now() - _campaignExistsCache.at < CAMPAIGN_EXISTS_TTL_MS) {
    return _campaignExistsCache.value;
  }
  try {
    const snap = await getAdminDb().collection(CAMPAIGNS_COLLECTION).limit(1).get();
    _campaignExistsCache = { at: Date.now(), value: !snap.empty };
    return _campaignExistsCache.value;
  } catch {
    // مش عارفين → نكمل عادي. الفشل هنا مايصحش يخفي رد على حملة.
    return true;
  }
}

/**
 * بيلغي كل الإرسالات المستنية للمحادثة دي عبر الحملات الشغالة.
 *
 * من غير ده، عميل قال «قف» النهاردة كان هيفضل في طابور حملة تانية شغالة وياخد
 * رسالة كمان بكرة — وهو **بالظبط** الموقف اللي بيخلي الناس تبلّغ.
 */
export async function cancelPendingForConversation(conversationId: string): Promise<void> {
  const db = getAdminDb();

  // استعلام **مجموعة** واحد على كل مستلمي كل الحملات بدل لفّة على الحملات
  // واستعلام لكل واحدة. النسخة الأولى كانت 26 استعلام لكل رسالة «قف»، وكانت
  // بتفوّت أي مستلم بعد أول 25 حملة. دي استعلام واحد بيلاقي الكل مهما كان
  // عددها.
  const snap = await db
    .collectionGroup(RECIPIENTS_SUBCOLLECTION)
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .limit(50)
    .get();

  for (const d of snap.docs) {
    const campaignId = String((d.data() as { campaignId?: string }).campaignId || '');
    // ⚠️ معاملة، مش تحديث مباشر: بين لحظة الاستعلام ولحظة الكتابة، المحرّك ممكن
    // يكون حجز نفس المستلم (`pending → sending`) وبقى على وشك يبعت. الكتابة
    // العمياء كانت هتحوّله لـ`skipped` والمحرّك يكمّل إرسال بردو — يعني رسالة
    // تسويقية لواحد لسه قايل «قف» من ثانية.
    const cancelled = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(d.ref);
      if (!fresh.exists || fresh.data()?.status !== 'pending') return false;
      tx.update(d.ref, { status: 'skipped', skipReason: 'opted_out', skippedAt: Timestamp.now() });
      return true;
    }).catch((e) => {
      console.error('[campaign-replies] cancel tx failed', safeErrorDetail(e));
      return false;
    });

    if (cancelled && campaignId) {
      await bumpCampaignStats(campaignId, { pending: -1, skipped: 1, optedOut: 1 });
    }
  }
}
