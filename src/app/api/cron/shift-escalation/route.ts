import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from '@/lib/shift-service';

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
}

export async function GET(req: NextRequest) {
  // Vercel Cron auth — header `authorization: Bearer <CRON_SECRET>` (set in Vercel)
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const config = await getShiftConfig();
    const escalationMs = config.escalationMinutes * 60 * 1000;
    const cutoff = Timestamp.fromMillis(Date.now() - escalationMs);

    const notifyFloor = Date.now() - 6 * 60 * 60 * 1000;

    let escalated = 0;
    const { day, shift } = getCurrentShiftSlot(config);
    const onShiftMods = shift ? await getOnShiftModerators(day, shift) : [];

    // Both official lines (Cveeez + PromptMaster) share the coverage rules since PromptMaster
    // joined the ownership model — a PromptMaster customer left waiting is the same failure.
    for (const collection of ['whatsapp_conversations', 'sales_whatsapp_conversations']) {
      // Find conversations: last inbound message > escalationMinutes ago, no outbound reply since,
      // assigned to a human moderator, status active
      const convs = await db.collection(collection)
        .where('status', '==', 'active')
        .where('lastMessageDirection', '==', 'inbound')
        // 24h so the coverage reconcile below survives a full shift (see escalation-check.ts
        // for the reasoning); notifications are still gated to 6h further down.
        .where('lastMessageAt', '<', cutoff)
        .where('lastMessageAt', '>', Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000))
        // Oldest first + a ceiling. The 24h window bounds this in normal operation, but the query had
        // no cap at all (the webhook's equivalent caps at 40), so a backlog would have read the whole
        // set in one run. Ascending order means each run drains the most overdue conversations first,
        // so a capped run still makes progress instead of re-reading the same arbitrary slice.
        .orderBy('lastMessageAt', 'asc')
        .limit(200)
        .get();

      for (const conv of convs.docs) {
        const data = conv.data();
        const owner = data.assignedModerator as string | undefined;

        // SHIFT COVERAGE catch-up. messages.ts stamps `needsCoverage` when an inbound
        // arrives, but a customer who writes at 16:55 is evaluated while their owner is
        // still on shift — nothing re-checks it after the 17:00 boundary, so that
        // message would stay invisible to the incoming shift. These docs are already
        // exactly "inbound, unanswered, active", which is the same predicate, so fix it
        // here. Runs before the notification throttle below on purpose: the throttle
        // controls how often we PING people, not whether the queue is correct.
        if (owner && owner !== 'AI' && !data.assignedToAi) {
          const shouldCover = !onShiftMods.includes(owner);
          if (!!data.needsCoverage !== shouldCover) {
            await conv.ref.update({
              needsCoverage: shouldCover,
              coverageSince: shouldCover ? Timestamp.now() : null,
            });
          }
        }

        // Notifications keep the 6h horizon even though the query now reaches back 24h.
        const lastMsgMs = (data.lastMessageAt as Timestamp | undefined)?.toMillis() || 0;
        if (lastMsgMs < notifyFloor) continue;

        // Skip already escalated this round
        if (data.escalationNotifiedAt) {
          const notified = (data.escalationNotifiedAt as Timestamp).toMillis();
          if (notified > Date.now() - 30 * 60 * 1000) continue; // re-notify only after 30 min
        }
        // Skip if assigned to AI
        if (data.assignedToAi) continue;

        const assignedMod = owner;
        const targetUids = onShiftMods.filter(uid => uid !== assignedMod);
        if (targetUids.length === 0 && !assignedMod) continue;

        const clientName = (data.clientName as string) || (data.clientPhone as string) || 'عميل';
        const isSales = collection === 'sales_whatsapp_conversations';
        await sendPushToUsers({
          userIds: [...(assignedMod ? [assignedMod] : []), ...targetUids],
          title: isSales ? '⏰ محادثة بدون رد · برومبت ماستر' : '⏰ محادثة بدون رد',
          body: `${clientName} مستنّي رد بقاله ${config.escalationMinutes}+ دقيقة`,
          conversationId: conv.id,
          // Same phone can sit on both lines — the channel makes the tap open the right one.
          ...(isSales ? { link: `/dashboard/whatsapp?conversation=${encodeURIComponent(conv.id)}&channel=promptmaster` } : {}),
          event: 'whatsapp_escalation',
          includeAdmins: true,
        });

        await conv.ref.update({ escalationNotifiedAt: Timestamp.now() });
        escalated++;
      }
    }

    return NextResponse.json({ ok: true, escalated, onShiftCount: onShiftMods.length, currentShift: shift });
  } catch (err) {
    console.error('[shift-escalation] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
