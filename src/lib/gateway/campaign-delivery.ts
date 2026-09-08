/**
 * كشف البلوك — إنذار الحظر المبكر الوحيد اللي نقدر نشوفه.
 *
 * ⚠️ ليه ده موجود: إحنا **عميان** عن أهم إشارة. لما عميل يحظر الرقم، رسايلنا
 * بتفضل «مُرسَلة» وعمرها ما توصل — وواتساب مش بيقولنا. والبلاغات والحظر من
 * المستخدمين هي **إشارة الحظر رقم واحد** عند Meta؛ العتبة المعروفة إن نسبة
 * حظر 2% كفاية تدمّر تقييم الرقم. من غير القياس ده، ممكن نفضل نبعت أسابيع
 * واحنا بنراكم بلوكات من غير ما ناخد بالنا لحد ما الرقم يقع.
 *
 * ليه مش webhook: الاشتراك في `message.ack` بيولّد 3-4 نداءات ويبهوك **لكل
 * رسالة** على كل الأرقام (مش الحملات بس) — دي تكلفة تشغيل حقيقية على Vercel،
 * ومعظمها بيتحذف من غير استخدام. بدلها بنسأل WAHA عن حالة رسايل الحملة **بس**،
 * على دفعات صغيرة، جوّه نبضة الحملة اللي شغالة أصلاً.
 *
 * قيم `ack` من واتساب: 1 = وصلت السيرفر · 2 = اتسلّمت للجهاز · 3 = اتقريت.
 * رسالة قاعدة على 1 بعد ساعات = الجهاز مش مستقبل منّنا: بلوك، أو رقم مش شغّال.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { wahaFetchChatMessages } from './waha-client';
import { toWahaChatId } from './normalize';
import { CAMPAIGNS_COLLECTION, RECIPIENTS_SUBCOLLECTION, setCampaignStatus } from './campaign-store';

/** قبل كده الرسالة لسه ممكن تكون في الطريق — التليفون مقفول مثلاً. */
const ACK_GRACE_MS = 3 * 60 * 60 * 1000;
/** كام مستلم نفحص في النبضة الواحدة (كل واحد = نداء WAHA). */
const CHECKS_PER_TICK = 4;
/** نسبة «مش متسلّمة» اللي توقف الحملة. أقل من 2% هي عتبة تدمير التقييم، فـ8%
 *  مع عيّنة صغيرة معناها إن حاجة اتكسرت فعلاً مش إحصائية عادية. */
const UNDELIVERED_HALT_RATE = 0.08;
const UNDELIVERED_MIN_SAMPLE = 12;

export type DeliveryState = 'delivered' | 'undelivered' | 'unknown';

/**
 * بيسأل WAHA عن حالة رسالة اتبعتت. بيرجّع `unknown` لو معرفناش — **مش**
 * `undelivered`، عشان فشل شبكة ما يتحسبش بلوك ويوقف حملة سليمة.
 */
export async function checkMessageDelivery(
  session: string,
  address: string,
  providerMessageId: string,
): Promise<{ state: DeliveryState; ack: number | null }> {
  if (!providerMessageId) return { state: 'unknown', ack: null };
  try {
    const msgs = await wahaFetchChatMessages(session, toWahaChatId(address), 25, 12000);
    if (!Array.isArray(msgs) || msgs.length === 0) return { state: 'unknown', ack: null };
    const mine = msgs.find((m) => {
      const id = (m as { id?: unknown }).id;
      const s = typeof id === 'string' ? id : (id as { _serialized?: string } | undefined)?._serialized;
      return s === providerMessageId;
    });
    if (!mine) return { state: 'unknown', ack: null }; // خرجت من نافذة آخر 25 رسالة
    const ack = typeof (mine as { ack?: unknown }).ack === 'number' ? (mine as { ack: number }).ack : null;
    if (ack == null) return { state: 'unknown', ack: null };
    // 2 = اتسلّمت للجهاز، 3 = اتقريت. أي حاجة أقل = لسه على السيرفر.
    return { state: ack >= 2 ? 'delivered' : 'undelivered', ack };
  } catch {
    return { state: 'unknown', ack: null };
  }
}

/**
 * بيفحص دفعة صغيرة من مستلمي الحملة اللي عدّى على إرسالهم وقت كافي، ويوقف
 * الحملة لو نسبة «مش متسلّمة» عدّت الحد.
 *
 * بيتنده من نبضة الحملة — من غير كرون زيادة ومن غير ويبهوك زيادة.
 */
export async function checkCampaignDelivery(campaignId: string): Promise<void> {
  const db = getAdminDb();
  const cutoff = Timestamp.fromMillis(Date.now() - ACK_GRACE_MS);

  let due;
  try {
    due = await db
      .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('status', '==', 'sent')
      .where('deliveryState', '==', null)
      .limit(CHECKS_PER_TICK)
      .get();
  } catch {
    // الفهرس مش موجود أو استعلام فشل — الفحص ده تحسين، مايوقفش الحملة
    return;
  }
  if (due.empty) return;

  for (const doc of due.docs) {
    const r = doc.data() as {
      sessionAssigned?: string; address?: string; providerMessageId?: string;
      sentAt?: Timestamp; repliedAt?: Timestamp;
    };
    if (!r.sentAt || r.sentAt.toMillis() > cutoff.toMillis()) continue; // لسه بدري

    // رد منه = وصلت مليون في المية، مفيش داعي نسأل WAHA
    if (r.repliedAt) {
      await doc.ref.update({ deliveryState: 'delivered', deliveryCheckedAt: Timestamp.now() }).catch(() => {});
      continue;
    }
    if (!r.sessionAssigned || !r.address) continue;

    const { state, ack } = await checkMessageDelivery(r.sessionAssigned, r.address, r.providerMessageId || '');
    if (state === 'unknown') {
      // مانكتبش `unknown` كحالة نهائية — نسيبها `null` عشان تتعاد المحاولة
      await doc.ref.update({ deliveryCheckedAt: Timestamp.now() }).catch(() => {});
      continue;
    }
    await doc.ref.update({
      deliveryState: state,
      deliveryAck: ack,
      deliveryCheckedAt: Timestamp.now(),
    }).catch(() => {});
  }

  await haltIfUndelivered(campaignId);
}

/** بيوقف الحملة لو نسبة «مش متسلّمة» بين اللي اتفحصوا عدّت الحد. */
async function haltIfUndelivered(campaignId: string): Promise<void> {
  try {
    const db = getAdminDb();
    const checked = await db
      .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('deliveryState', 'in', ['delivered', 'undelivered'])
      .limit(200)
      .get();
    if (checked.size < UNDELIVERED_MIN_SAMPLE) return;

    const bad = checked.docs.filter((d) => d.data().deliveryState === 'undelivered').length;
    const rate = bad / checked.size;
    if (rate < UNDELIVERED_HALT_RATE) return;

    await setCampaignStatus(campaignId, 'halted', {
      haltedReason:
        `⚠️ ${Math.round(rate * 100)}% من الرسايل المفحوصة (${bad} من ${checked.size}) مـوصلتش للجهاز — ` +
        `ده غالبًا حظر من المستقبلين. الحملة وقفت أوتوماتيك. راجع نص العرض قبل ما تكمّل.`,
    });
    console.warn(`[campaign-delivery] halted ${campaignId} — undelivered ${bad}/${checked.size}`);
  } catch (e) {
    console.error('[campaign-delivery] halt check failed', e);
  }
}

/** ملخّص التوصيل للعرض في الواجهة. */
export async function deliverySummary(campaignId: string): Promise<{
  delivered: number; undelivered: number; unchecked: number;
}> {
  const db = getAdminDb();
  const out = { delivered: 0, undelivered: 0, unchecked: 0 };
  try {
    const snap = await db
      .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .where('status', '==', 'sent')
      .limit(500)
      .get();
    for (const d of snap.docs) {
      const s = d.data().deliveryState;
      if (s === 'delivered') out.delivered++;
      else if (s === 'undelivered') out.undelivered++;
      else out.unchecked++;
    }
  } catch {
    /* أفضل جهد */
  }
  return out;
}
