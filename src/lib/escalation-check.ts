import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import { sendPushToUsers } from './push-fcm';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from './shift-service';

/**
 * Checks for active conversations that have been waiting too long without a reply.
 * Sends escalation push notifications to on-shift moderators (or admins if no one on shift).
 * Designed to run from the webhook (fire-and-forget) — no separate cron needed.
 */
// `collection`: the official line to scan. PromptMaster (sales_whatsapp_conversations) shares
// the same coverage rules since it joined the ownership model — and needs the same
// (status, lastMessageDirection, lastMessageAt) composite index.
export async function checkAndEscalateStuckConversations(
  collection = 'whatsapp_conversations',
): Promise<{ escalated: number; checked: number }> {
  if (getApps().length === 0) return { escalated: 0, checked: 0 };

  try {
    const db = getFirestore();
    const config = await getShiftConfig();
    const escalationMs = config.escalationMinutes * 60 * 1000;
    const now = Date.now();
    const cutoff = Timestamp.fromMillis(now - escalationMs);
    // 24h, not 6h. The window has two jobs and they need different spans: NOTIFYING
    // about a stale thread is only useful for a few hours, but RECONCILING the coverage
    // flag has to survive a whole shift — a customer who wrote at 09:30 is already 7.5h
    // old when the 17:00 handover happens, so a 6h window meant the incoming shift never
    // saw them. The 6h rule still gates the notification below.
    const reconcileFloor = Timestamp.fromMillis(now - 24 * 60 * 60 * 1000);
    const notifyFloor = now - 6 * 60 * 60 * 1000;

    const convs = await db.collection(collection)
      .where('status', '==', 'active')
      .where('lastMessageDirection', '==', 'inbound')
      .where('lastMessageAt', '<', cutoff)
      .where('lastMessageAt', '>', reconcileFloor)
      .limit(40)
      .get();

    if (convs.empty) return { escalated: 0, checked: 0 };

    const { day, shift } = getCurrentShiftSlot(config);
    const onShiftMods = shift ? await getOnShiftModerators(day, shift) : [];

    let escalated = 0;
    for (const conv of convs.docs) {
      const data = conv.data();

      // SHIFT COVERAGE reconciliation. messages.ts stamps needsCoverage when an inbound
      // arrives, but a customer who writes at 16:55 is judged while their owner is still
      // on shift and nothing re-checks it after the 17:00 boundary. This loop already
      // scans exactly "active + inbound + unanswered", so fix it here.
      // Deliberately duplicated from the shift-escalation cron: that route has no entry
      // in vercel.json and depends on an external cron-job.org job, whereas this runs on
      // every webhook — so this is the copy that is actually guaranteed to execute.
      // Placed BEFORE the notification throttle: the throttle governs how often people
      // are pinged, not whether the coverage queue is correct.
      const owner = data.assignedModerator as string | undefined;
      if (owner && owner !== 'AI' && !data.assignedToAi) {
        const shouldCover = !onShiftMods.includes(owner);
        if (!!data.needsCoverage !== shouldCover) {
          await conv.ref.update({
            needsCoverage: shouldCover,
            coverageSince: shouldCover ? Timestamp.now() : null,
          });
        }
      }

      if (data.assignedToAi) continue;

      // Notifications keep the old 6h horizon — pinging people about a thread that has
      // been sitting for most of a day is noise, but the flag above still had to be fixed.
      const lastMsgMs = (data.lastMessageAt as Timestamp | undefined)?.toMillis() || 0;
      if (lastMsgMs < notifyFloor) continue;

      const lastNotified = (data.escalationNotifiedAt as Timestamp | undefined)?.toMillis() || 0;
      // Re-notify only if 30+ minutes since last escalation push
      if (now - lastNotified < 30 * 60 * 1000) continue;

      const assignedMod = data.assignedModerator as string | undefined;
      const targets = new Set<string>();
      if (assignedMod) targets.add(assignedMod);
      onShiftMods.forEach(uid => targets.add(uid));

      if (targets.size === 0) continue;

      const clientName = (data.clientName as string) || (data.clientPhone as string) || 'عميل';
      await sendPushToUsers({
        userIds: [...targets],
        title: collection === 'whatsapp_conversations' ? '⏰ محادثة بدون رد' : '⏰ محادثة بدون رد · برومبت ماستر',
        body: `${clientName} مستنّي رد بقاله ${config.escalationMinutes}+ دقيقة`,
        conversationId: conv.id,
        // Same phone can sit on both lines — the channel makes the tap open the right one.
        ...(collection === 'whatsapp_conversations'
          ? {}
          : { link: `/dashboard/whatsapp?conversation=${encodeURIComponent(conv.id)}&channel=promptmaster` }),
        event: 'whatsapp_escalation',
        includeAdmins: true,
      });

      await conv.ref.update({ escalationNotifiedAt: Timestamp.now() });
      escalated++;
    }

    return { escalated, checked: convs.size };
  } catch (err) {
    console.error('[escalation-check] error', err);
    return { escalated: 0, checked: 0 };
  }
}
