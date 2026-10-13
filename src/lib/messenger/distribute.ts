// توزيع رسايل الماسنجر على المودريتورز (أكتوبر 2026، طلب المالك: «زي الواتساب بالظبط»).
//
// الماسنجر كان قناة مشتركة عن قصد — كل المودريتورز شايفين كل المحادثات ومحدش متعيّن
// عليها. بقى عليه نفس نموذج الملكية بتاع البوابة والخط الرسمي بالحرف:
//   · محادثة بلا صاحب → توزيع بالعدل على اللي على الشيفت ومسموح لهم بالبراند
//     (`assignConversation` + `distribution_state/{brand}` المشترك بين قنوات البراند،
//     فمكة ستور على البوابة والماسنجر عدّاد واحد) — نفس `assignGatewayConversation`.
//   · محادثة ليها صاحب برّه الشيفت → `needsCoverage` (نفس `coverageOnInbound`).
//   · تنبيه اللي استلم / صاحب المحادثة / الإدارة — نفس `distributeOfficialInbound`.
// مفيش AI صاحب على الماسنجر (اقتراحات بس)، فلو محدش على الشيفت المحادثة بتفضل بلا صاحب
// وظاهرة للكل، وأول رسالة بعد كده بتعيد المحاولة.

import { assignConversation, readAssignmentRoster } from '../whatsapp/assign';
import { coverageOnInbound, type OwnableConversation } from '../whatsapp/ownership';
import { getDistributionSettings } from '../whatsapp/settings';
import { getDb, Timestamp } from '../whatsapp/db';
import { CHANNELS } from '../channel-config';

const CONV_COLLECTION = 'messenger_conversations';

export async function distributeMessengerInbound(params: {
  psid: string;
  brandId: string;
  clientName?: string;
  messageText?: string;
}): Promise<void> {
  const db = getDb();
  const ref = db.collection(CONV_COLLECTION).doc(params.psid);
  const conv = (await ref.get()).data() as (OwnableConversation & Record<string, unknown>) | undefined;
  if (!conv) return;

  const { sendPushToUsers } = await import('@/lib/push-fcm');
  const clientLabel = params.clientName || String(conv.clientName || '') || 'عميل ماسنجر';
  const title = CHANNELS.messenger.label;
  const link = `/dashboard/whatsapp?conversation=${encodeURIComponent(params.psid)}&channel=messenger`;
  const preview = params.messageText ? params.messageText.slice(0, 100) : 'رسالة جديدة';

  // 1. بلا صاحب → توزيع (مرة واحدة؛ الحارس بيمنع إعادة التوزيع مع كل رسالة).
  if (!conv.assignedModerator) {
    let assigned: { id: string; name: string } | null = null;
    if ((await getDistributionSettings()).distributionEnabled) {
      const roster = await readAssignmentRoster(db, params.brandId, Date.now());
      const result = await db.runTransaction(async (tx) => {
        const r = await assignConversation(db, {
          collection: CONV_COLLECTION,
          conversationId: params.psid,
          to: 'AUTO',
          brand: params.brandId,
          roster,
          reason: 'new_conversation',
          guard: (c) => !c.assignedModerator,
          transaction: tx,
        });
        if (r.changed) {
          tx.update(ref, {
            ...r.ownershipFields,
            needsCoverage: false,
            coverageSince: null,
            coveredBy: [],
            updatedAt: Timestamp.now(),
          });
        }
        return r;
      });
      if (result.changed && result.assignedTo) assigned = { id: result.assignedTo, name: result.assignedName || result.assignedTo };
    }
    if (assigned) {
      console.log(`[messenger-distribution] ${params.psid} (${params.brandId}) → ${assigned.name}`);
      await db.collection('notifications').add({
        userId: assigned.id,
        title: `💬 محادثة جديدة · ${title}`,
        message: `تم تعيينك على محادثة ${clientLabel}`,
        type: 'whatsapp_assignment',
        link,
        read: false,
        createdAt: Timestamp.now(),
      });
      await sendPushToUsers({
        userIds: [assigned.id],
        title: `💬 محادثة جديدة · ${title}`,
        body: `${clientLabel}: ${preview}`,
        conversationId: params.psid,
        link,
        event: 'whatsapp_assignment',
        includeAdmins: true,
      });
      return;
    }
    // محدش على الشيفت → تفضل بلا صاحب (ظاهرة للكل)، والإدارة تعرف.
    await sendPushToUsers({ userIds: [], title: `💬 ${clientLabel} · ${title}`, body: preview, conversationId: params.psid, link, event: 'whatsapp_message', includeAdmins: true });
    return;
  }

  // 2. ليها صاحب → التغطية لو صاحبها برّه الشيفت، وتنبيه صاحبها.
  const onShiftUids = await import('@/lib/shift-service')
    .then((m) => m.getOnShiftModeratorSet())
    .then((r) => r.uids)
    .catch(() => null);
  const shouldCover = coverageOnInbound(conv, onShiftUids);
  if (shouldCover !== null && shouldCover !== (conv.needsCoverage === true)) {
    await ref.update({ needsCoverage: shouldCover, coverageSince: shouldCover ? Timestamp.now() : null });
  }
  const owner = String(conv.assignedModerator);
  await sendPushToUsers({
    userIds: owner === 'AI' ? [] : [owner],
    title: `💬 ${clientLabel} · ${title}`,
    body: preview,
    conversationId: params.psid,
    link,
    event: 'whatsapp_message',
    includeAdmins: true,
  });
}
