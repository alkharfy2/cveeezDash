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
import { bumpCampaignStats, RECIPIENTS_SUBCOLLECTION, CAMPAIGNS_COLLECTION } from './campaign-store';

/**
 * قبل كده الرسالة لسه ممكن تكون في الطريق.
 *
 * 12 ساعة مش 3: أكتر سبب لرسالة «مـوصلتش» هو **تليفون مقفول**، مش بلوك. 3 ساعات
 * كانت هتخلي أي حد نايم أو بطاريته فاضية يتحسب حظر.
 */
const ACK_GRACE_MS = 12 * 60 * 60 * 1000;

/**
 * كام مستلم نفحص في النبضة الواحدة.
 *
 * ⚠️ اتنين مش أربعة، والمهلة 8 ثواني مش 12: النبضة كلها حدها 60 ثانية على Vercel،
 * وفيها كمان الإرسال نفسه (بتأخير بشري لحد ~20ث). 4 فحوص × 12ث = 48ث لوحدهم،
 * يعني نبضة واحدة بطيئة كانت هتاكل الميزانية وتموت قبل ما تبعت.
 */
const CHECKS_PER_TICK = 2;
const CHECK_TIMEOUT_MS = 8000;

/**
 * ⚠️ **الإيقاف مابقاش هنا.** النسخة القديمة كانت بتوقف الحملة لما «مـوصلتش» تعدّي
 * 20% على الحملة **كلها** — وحملة 19 سبتمبر كان فيها رقمين عند 10–12% لأيام
 * (واحد منهم اتطرد من واتساب) والمتوسط مع الرقمين السليمين فضل تحت 8%، فالعتبة
 * عمرها ما اشتغلت. دلوقتي الفحص هنا بيعدّ بس (`numberStats` لكل رقم)، والحكم في
 * `autoHaltReason` (campaign-risk-rules.ts) لكل رقم على حدة ومن آخر استئناف.
 */

/** بعد كام محاولة فاشلة نسيب المستلم في حاله بدل ما نعيد الفحص للأبد. */
const MAX_UNKNOWN_ATTEMPTS = 3;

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
    // 50 مش 25: رسالتنا لازم تكون لسه جوّه النافذة عشان نقرا حالتها. لو خرجت،
    // بنرجّع `unknown` ومش بنعرف أبدًا إن الشخص ده حاظرنا.
    //
    // الحالة دي أندر مما تبدو: اللي بيحظرنا **بيبطل يكتب**، فالشات بيهدى ورسالتنا
    // بتفضل قريبة من الآخر. اللي بيخلي الرسالة تخرج من النافذة هو شات **نشط** —
    // يعني بالظبط الحالة اللي محدش فيها حاظرنا. بس النافذة الأوسع بتقفل الحالة
    // النادرة اللي حد بيكتب كتير وبعدين يحظر.
    const msgs = await wahaFetchChatMessages(session, toWahaChatId(address), 50, CHECK_TIMEOUT_MS);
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
 * بيفحص دفعة صغيرة من مستلمي الحملة اللي عدّى على إرسالهم وقت كافي، وبيعدّ
 * النتيجة على الرقم اللي بعت (`numberStats`) — الحكم بالإيقاف في المحرّك.
 *
 * بيتنده من نبضة الحملة — من غير كرون زيادة ومن غير ويبهوك زيادة.
 */
export async function checkCampaignDelivery(campaignId: string): Promise<void> {
  const db = getAdminDb();
  const cutoff = Timestamp.fromMillis(Date.now() - ACK_GRACE_MS);

  const recipientsRef = db
    .collection(CAMPAIGNS_COLLECTION).doc(campaignId)
    .collection(RECIPIENTS_SUBCOLLECTION);

  let due;
  try {
    due = await recipientsRef
      .where('status', '==', 'sent')
      .where('deliveryState', '==', null)
      .limit(CHECKS_PER_TICK)
      .get();
  } catch {
    // الفهرس مش موجود أو استعلام فشل — الفحص ده تحسين، مايوقفش الحملة
    return;
  }

  if (due.empty) {
    // ⚠️ Firestore بيعتبر `null` **قيمة حقيقية**: المستندات اللي الحقل **ناقص**
    // فيها خالص مش بترجع في الاستعلام ده. والمستلمين اللي اتبنوا قبل ما الميزة
    // دي تتضاف مالهمش الحقل — يعني الحملة الشغالة دلوقتي كانت هتفضل بلا أي فحص
    // توصيل للأبد، وإحنا فاكرين إن الحماية شغالة.
    // بنداوي نفسنا: بنعلّم دفعة صغيرة بـ`null` والنبضة الجاية بتلقطهم.
    await backfillDeliveryField(recipientsRef);
    return;
  }

  for (const doc of due.docs) {
    const r = doc.data() as {
      sessionAssigned?: string; address?: string; providerMessageId?: string;
      sentAt?: Timestamp; repliedAt?: Timestamp; numberLabel?: string;
    };
    if (!r.sentAt || r.sentAt.toMillis() > cutoff.toMillis()) continue; // لسه بدري
    const numberLabel = r.numberLabel || r.sessionAssigned || 'unknown';

    // رد منه = وصلت مليون في المية، مفيش داعي نسأل WAHA
    if (r.repliedAt) {
      const ok = await doc.ref.update({ deliveryState: 'delivered', deliveryCheckedAt: Timestamp.now() })
        .then(() => true).catch(() => false);
      if (ok) await bumpCampaignStats(campaignId, {}, { label: numberLabel, deltas: { delivered: 1 } });
      continue;
    }
    if (!r.sessionAssigned || !r.address) continue;

    const { state, ack } = await checkMessageDelivery(r.sessionAssigned, r.address, r.providerMessageId || '');
    if (state === 'unknown') {
      // رسالتنا خرجت من نافذة آخر رسايل الشات، أو WAHA مردّش. بنعيد المحاولة —
      // بس **بعدد محدود**: من غير العدّاد ده، نفس الشوية دول كانوا هيتفحصوا كل
      // نبضة للأبد وياكلوا ميزانية النبضة من غير ما يوصلوا لنتيجة أبدًا.
      const attempts = ((doc.data() as { deliveryUnknownAttempts?: number }).deliveryUnknownAttempts || 0) + 1;
      await doc.ref.update(
        attempts >= MAX_UNKNOWN_ATTEMPTS
          ? { deliveryState: 'unknown', deliveryUnknownAttempts: attempts, deliveryCheckedAt: Timestamp.now() }
          : { deliveryUnknownAttempts: attempts, deliveryCheckedAt: Timestamp.now() },
      ).catch(() => {});
      continue;
    }
    const ok = await doc.ref.update({
      deliveryState: state,
      deliveryAck: ack,
      deliveryCheckedAt: Timestamp.now(),
    }).then(() => true).catch(() => false);
    // العدّاد بيزيد بس لو الحالة اتكتبت — وإلا نفس المستلم يتعدّ مرتين
    if (ok) await bumpCampaignStats(campaignId, {}, { label: numberLabel, deltas: { [state]: 1 } });
  }
}

/**
 * بيعلّم المستلمين القدام (اللي اتبنوا قبل ما الميزة تتضاف) بـ`deliveryState: null`
 * عشان استعلام الفحص يقدر يلاقيهم. دفعة صغيرة كل نبضة — بيداوي نفسه بالتدريج.
 */
async function backfillDeliveryField(
  recipientsRef: FirebaseFirestore.CollectionReference,
): Promise<void> {
  try {
    const snap = await recipientsRef.where('status', '==', 'sent').limit(10).get();
    if (snap.empty) return;
    const missing = snap.docs.filter((d) => (d.data() as { deliveryState?: unknown }).deliveryState === undefined);
    if (missing.length === 0) return;
    const batch = recipientsRef.firestore.batch();
    for (const d of missing) batch.update(d.ref, { deliveryState: null });
    await batch.commit();
    console.warn(`[campaign-delivery] backfilled deliveryState على ${missing.length} مستلم قديم`);
  } catch (e) {
    console.error('[campaign-delivery] backfill failed', e);
  }
}
