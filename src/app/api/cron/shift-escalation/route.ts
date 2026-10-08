import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue, type DocumentReference } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from '@/lib/shift-service';
import { findBestModerator } from '@/lib/whatsapp/distribution';
import { moderatorAssignmentFields, aiAssignmentFields } from '@/lib/whatsapp/conversations';
import { addConversationNote } from '@/lib/whatsapp-firestore';
import { isLocked } from '@/lib/whatsapp/ownership';
import { officialLineForCollection } from '@/lib/whatsapp/official-line';
import { canAiTakeOver } from '@/lib/whatsapp/ai-policy';
import { decideEscalation, ESCALATION_ATTEMPT } from '@/lib/whatsapp/escalation-policy';
import { sendOwnerWhatsApp } from '@/lib/notify/staff-sender';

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

const NOTIFY_EVERY_MS = 30 * 60 * 1000;

const tsMs = (v: unknown): number => (v as Timestamp | undefined)?.toMillis?.() ?? 0;

/**
 * Moves a still-unanswered conversation inside a transaction. Re-checks everything the
 * decision relied on, so a moderator who replied (or another job that moved it) between
 * the query and this write always wins. Returns false when nothing was written.
 */
async function moveIfStillWaiting(
  ref: DocumentReference,
  expectedOwner: string | null,
  fields: Record<string, unknown>,
): Promise<boolean> {
  const db = getFirestore();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const c = snap.data();
    if (!c) return false;
    if (c.lastMessageDirection !== 'inbound') return false;
    if (c.firstModeratorReplyAt || c.lastHumanReplyAt) return false;
    if (isLocked(c)) return false;
    if (((c.assignedModerator as string | undefined) || null) !== expectedOwner) return false;
    tx.update(ref, fields);
    return true;
  });
}

export async function GET(req: NextRequest) {
  // Cron auth — header `authorization: Bearer <CRON_SECRET>`.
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

    let notified = 0;
    let transferred = 0;
    let escalatedToAi = 0;
    let managementAlerted = 0;
    const { day, shift } = getCurrentShiftSlot(config);
    const onShiftMods = shift ? await getOnShiftModerators(day, shift) : [];

    // Both official lines (Cveeez + PromptMaster) share the coverage rules since PromptMaster
    // joined the ownership model — a PromptMaster customer left waiting is the same failure.
    for (const collection of ['whatsapp_conversations', 'sales_whatsapp_conversations']) {
      const line = officialLineForCollection(collection);
      if (!line) continue;
      const isSales = line.id === 'promptmaster';
      const deepLink = (convId: string) =>
        isSales ? { link: `/dashboard/whatsapp?conversation=${encodeURIComponent(convId)}&channel=promptmaster` } : {};

      // Find conversations: last inbound message > escalationMinutes ago, no outbound reply since,
      // status active.
      const convs = await db.collection(collection)
        .where('status', '==', 'active')
        .where('lastMessageDirection', '==', 'inbound')
        // 24h so the coverage reconcile below survives a full shift (see escalation-check.ts
        // for the reasoning); notifications are still gated to 6h further down.
        .where('lastMessageAt', '<', cutoff)
        .where('lastMessageAt', '>', Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000))
        // Oldest first + a ceiling, so a capped run still drains the most overdue first.
        .orderBy('lastMessageAt', 'asc')
        .limit(200)
        .get();

      for (const conv of convs.docs) {
        const data = conv.data();
        const owner = (data.assignedModerator as string | undefined) || null;

        // SHIFT COVERAGE catch-up. messages.ts stamps `needsCoverage` when an inbound
        // arrives, but a customer who writes at 16:55 is evaluated while their owner is
        // still on shift — nothing re-checks it after the 17:00 boundary, so that
        // message would stay invisible to the incoming shift. These docs are already
        // exactly "inbound, unanswered, active", which is the same predicate, so fix it
        // here. Runs for EVERY conversation (also ones already answered once — the WIP draft
        // skipped those and silently brought back the hidden-evening-customer bug).
        if (owner && owner !== 'AI' && !data.assignedToAi) {
          const shouldCover = !onShiftMods.includes(owner);
          if (!!data.needsCoverage !== shouldCover) {
            await conv.ref.update({
              needsCoverage: shouldCover,
              coverageSince: shouldCover ? Timestamp.now() : null,
            });
          }
        }

        // Notifications and moves keep the 6h horizon even though the query reaches back 24h.
        const lastMsgMs = tsMs(data.lastMessageAt);
        if (lastMsgMs < notifyFloor) continue;

        const nowMs = Date.now();
        const action = decideEscalation(
          {
            assignedToAi: data.assignedToAi === true,
            locked: isLocked(data),
            // lastHumanReplyAt covers every conversation answered before firstModeratorReplyAt
            // existed — without it, old customers would look "never answered" and get moved.
            humanReplied: !!(data.firstModeratorReplyAt || data.lastHumanReplyAt),
            escalationAttempts: data.escalationAttempts as number | undefined,
            lastEscalationAtMs: tsMs(data.lastEscalationAt) || undefined,
            escalationNotifiedAtMs: tsMs(data.escalationNotifiedAt) || undefined,
          },
          { nowMs, escalationMs, notifyEveryMs: NOTIFY_EVERY_MS },
        );
        if (action.kind === 'skip') continue;

        const clientName = (data.clientName as string) || (data.clientPhone as string) || 'عميل';

        if (action.kind === 'notify') {
          const targetUids = onShiftMods.filter((uid) => uid !== owner);
          if (targetUids.length === 0 && !owner) continue;
          await sendPushToUsers({
            userIds: [...(owner ? [owner] : []), ...targetUids],
            title: isSales ? '⏰ محادثة بدون رد · برومبت ماستر' : '⏰ محادثة بدون رد',
            body: `${clientName} مستنّي رد بقاله ${config.escalationMinutes}+ دقيقة`,
            conversationId: conv.id,
            ...deepLink(conv.id),
            event: 'whatsapp_escalation',
            includeAdmins: true,
          });
          await conv.ref.update({ escalationNotifiedAt: Timestamp.now() });
          notified++;
          continue;
        }

        // ── 1) Move to another active moderator of the same brand ─────────────────────
        if (action.kind === 'transfer') {
          let next: Awaited<ReturnType<typeof findBestModerator>> = null;
          try {
            next = await findBestModerator(line.brand, collection, { excludeUids: owner ? [owner] : [] });
          } catch (err) {
            console.error(`[escalation] moderator lookup failed for ${conv.id}:`, err);
          }
          if (next && !next.isAi) {
            const moved = await moveIfStillWaiting(conv.ref, owner, {
              ...moderatorAssignmentFields(next.id, next.name, 'escalation'),
              escalationAttempts: ESCALATION_ATTEMPT.TRANSFERRED,
              lastEscalationAt: Timestamp.now(),
              escalationNotifiedAt: Timestamp.now(),
              escalationHistory: FieldValue.arrayUnion({
                from: owner || 'unassigned',
                to: next.id,
                at: Timestamp.now(),
                reason: `no_response_after_${config.escalationMinutes}min`,
              }),
            });
            if (moved) {
              await addConversationNote(
                conv.id,
                `⚠️ تحويل تلقائي: ${data.assignedModeratorName || owner || 'محدش'} ماردّش خلال ${config.escalationMinutes} دقيقة → اتحولت لـ${next.name}`,
                'system',
                'نظام التصعيد',
                collection,
              );
              await sendPushToUsers({
                userIds: [next.id],
                title: isSales ? '⚠️ محادثة اتحولت لك · برومبت ماستر' : '⚠️ محادثة اتحولت لك',
                body: `${clientName} — المودريتور اللي قبلك ماردّش خلال ${config.escalationMinutes} دقيقة`,
                conversationId: conv.id,
                ...deepLink(conv.id),
                event: 'whatsapp_escalation',
                includeAdmins: true,
              });
              transferred++;
            }
            continue;
          }
          // No colleague available → same as a second miss.
        }

        // ── 2) Nobody else / second miss: AI only at night with nobody active, else management ──
        const ai = await canAiTakeOver(line.id, nowMs);
        if (ai.ok) {
          const moved = await moveIfStillWaiting(conv.ref, owner, {
            ...aiAssignmentFields('escalation'),
            escalationAttempts: ESCALATION_ATTEMPT.DONE,
            lastEscalationAt: Timestamp.now(),
            escalationNotifiedAt: Timestamp.now(),
            escalationHistory: FieldValue.arrayUnion({
              from: owner || 'unassigned',
              to: 'AI',
              at: Timestamp.now(),
              reason: 'night_window_no_active_moderator',
            }),
          });
          if (moved) {
            await addConversationNote(
              conv.id,
              '🤖 تحويل تلقائي للـAI: بالليل ومفيش مودريتور نشط',
              'system',
              'نظام التصعيد',
              collection,
            );
            escalatedToAi++;
          }
          continue;
        }

        // Daytime (or someone active, or a suggestion-only line): the conversation stays with a
        // person and management is told. Recorded so the next run does not alert again.
        await conv.ref.update({
          escalationAttempts: ESCALATION_ATTEMPT.DONE,
          lastEscalationAt: Timestamp.now(),
          escalationNotifiedAt: Timestamp.now(),
          escalationHistory: FieldValue.arrayUnion({
            from: owner || 'unassigned',
            to: 'management',
            at: Timestamp.now(),
            reason: `management_alerted:${ai.reason}`,
          }),
        });
        const waitedMinutes = Math.round((nowMs - lastMsgMs) / 60000);
        await sendPushToUsers({
          userIds: owner ? [owner] : [],
          title: isSales ? '🚨 محادثة محتاجة رد · برومبت ماستر' : '🚨 محادثة محتاجة رد',
          body: `${clientName} مستني بقاله ${waitedMinutes} دقيقة ومفيش مودريتور تاني متاح يستلمها`,
          conversationId: conv.id,
          ...deepLink(conv.id),
          event: 'whatsapp_escalation',
          includeAdmins: true,
        });
        await sendOwnerWhatsApp(
          `🚨 محادثة من غير رد${isSales ? ' · برومبت ماستر' : ''}\n` +
            `العميل: ${clientName}\n` +
            `مستني: ${waitedMinutes} دقيقة\n` +
            `مع: ${data.assignedModeratorName || 'محدش'}\n` +
            'مفيش مودريتور تاني متاح يستلمها دلوقتي.',
          { kind: 'escalation_management', ref: conv.id },
        );
        managementAlerted++;
      }
    }

    return NextResponse.json({
      ok: true,
      notified,
      transferred,
      escalatedToAi,
      managementAlerted,
      onShiftCount: onShiftMods.length,
      currentShift: shift,
    });
  } catch (err) {
    console.error('[shift-escalation] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
