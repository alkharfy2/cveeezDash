import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from '@/lib/shift-service';
import { findBestModerator } from '@/lib/whatsapp/distribution';
import { assignModerator, assignToAi } from '@/lib/whatsapp/conversations';
import { addConversationNote } from '@/lib/whatsapp-firestore';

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

    let notified = 0;
    let transferred = 0;
    let escalatedToAi = 0;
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

        // ── منع التحويل بعد أول رد من المودريتور (أكتوبر 2026) ──────────────────
        // إذا كان هناك firstModeratorReplyAt، معناها المودريتور رد مرة واحدة على الأقل
        // وبالتالي المحادثة أصبحت ملكه. لا يتم التحويل التلقائي بعد ذلك.
        // التنبيهات فقط تُرسل عبر post-reply-alerts cron.
        if (data.firstModeratorReplyAt) {
          continue;
        }

        // SHIFT COVERAGE catch-up
        if (owner && owner !== 'AI' && !data.assignedToAi) {
          const shouldCover = !onShiftMods.includes(owner);
          if (!!data.needsCoverage !== shouldCover) {
            await conv.ref.update({
              needsCoverage: shouldCover,
              coverageSince: shouldCover ? Timestamp.now() : null,
            });
          }
        }

        const lastMsgMs = (data.lastMessageAt as Timestamp | undefined)?.toMillis() || 0;
        if (lastMsgMs < notifyFloor) continue;
        if (data.assignedToAi) continue;

        const escalationAttempts = (data.escalationAttempts as number | undefined) || 0;
        const clientName = (data.clientName as string) || (data.clientPhone as string) || 'عميل';
        const isSales = collection === 'sales_whatsapp_conversations';
        const brand = isSales ? 'promptmaster' : 'cveeez';

        // ══════════════════════════════════════════════════════════════════════════
        // المنطق الجديد: التحويل التدريجي
        // المحاولة 0: تحويل لمودريتور تاني
        // المحاولة 1: تحويل للـ AI
        // المحاولة 2+: تنبيه فقط
        // ══════════════════════════════════════════════════════════════════════════
        
        if (escalationAttempts === 0) {
          // ── المحاولة الأولى: تحويل لمودريتور تاني ────────────────
          if (data.escalationNotifiedAt) {
            const notifiedTime = (data.escalationNotifiedAt as Timestamp).toMillis();
            if (notifiedTime > Date.now() - 30 * 60 * 1000) continue;
          }

          const currentOwner = owner;
          const eligibleMods = onShiftMods.filter(uid => uid !== currentOwner);
          
          if (eligibleMods.length > 0) {
            try {
              const nextMod = await findBestModerator(brand, collection);
              
              if (nextMod && !nextMod.isAi && nextMod.id !== currentOwner) {
                await assignModerator(conv.id, nextMod.id, nextMod.name, collection);
                
                await conv.ref.update({
                  escalationAttempts: 1,
                  lastEscalationAt: Timestamp.now(),
                  escalationHistory: FieldValue.arrayUnion({
                    from: currentOwner || 'unassigned',
                    to: nextMod.id,
                    at: Timestamp.now(),
                    reason: `no_response_after_${config.escalationMinutes}min`,
                  }),
                  escalationNotifiedAt: Timestamp.now(),
                });

                await addConversationNote(
                  conv.id,
                  `⚠️ تحويل تلقائي (محاولة 1): لم يرد ${data.assignedModeratorName || currentOwner} خلال ${config.escalationMinutes} دقيقة → تم التحويل لـ${nextMod.name}`,
                  'system',
                  'نظام التصعيد',
                  collection,
                );

                await sendPushToUsers({
                  userIds: [nextMod.id],
                  title: isSales ? '⚠️ محادثة محولة إليك · برومبت ماستر' : '⚠️ محادثة محولة إليك',
                  body: `${clientName} - لم يرد المودريتور السابق خلال ${config.escalationMinutes} دقيقة`,
                  conversationId: conv.id,
                  ...(isSales ? { link: `/dashboard/whatsapp?conversation=${encodeURIComponent(conv.id)}&channel=promptmaster` } : {}),
                  event: 'whatsapp_escalation',
                  includeAdmins: true,
                });

                transferred++;
                continue;
              }
            } catch (err) {
              console.error(`[escalation] Failed to find moderator for ${conv.id}:`, err);
            }
          }
          
          // No moderator available, escalate to AI immediately
          await assignToAi(conv.id, collection);
          
          await conv.ref.update({
            escalationAttempts: 2,
            lastEscalationAt: Timestamp.now(),
            escalationHistory: FieldValue.arrayUnion({
              from: currentOwner || 'unassigned',
              to: 'AI',
              at: Timestamp.now(),
              reason: 'no_moderator_available',
            }),
            escalationNotifiedAt: Timestamp.now(),
          });

          await addConversationNote(
            conv.id,
            `🤖 تحويل تلقائي للـAI: لا يوجد مودريتور متاح على الشيفت الحالي`,
            'system',
            'نظام التصعيد',
            collection,
          );

          escalatedToAi++;
        } else if (escalationAttempts === 1) {
          // ── المحاولة الثانية: المودريتور التاني ما ردش، تحويل للـ AI ─────────────
          const lastEscalation = (data.lastEscalationAt as Timestamp | undefined)?.toMillis() || 0;
          if (lastEscalation > Date.now() - 30 * 60 * 1000) continue;

          const previousOwner = owner;
          
          await assignToAi(conv.id, collection);
          
          await conv.ref.update({
            escalationAttempts: 2,
            lastEscalationAt: Timestamp.now(),
            escalationHistory: FieldValue.arrayUnion({
              from: previousOwner || 'unknown',
              to: 'AI',
              at: Timestamp.now(),
              reason: `second_moderator_no_response_after_${config.escalationMinutes}min`,
            }),
            escalationNotifiedAt: Timestamp.now(),
          });

          await addConversationNote(
            conv.id,
            `🤖 تحويل تلقائي للـAI (محاولة 2): المودريتور الثاني لم يرد خلال ${config.escalationMinutes} دقيقة`,
            'system',
            'نظام التصعيد',
            collection,
          );

          await sendPushToUsers({
            userIds: [],
            title: isSales ? '🤖 تحويل للـAI · برومبت ماستر' : '🤖 تحويل للـAI',
            body: `${clientName} - تم التحويل للـAI بعد محاولتين فاشلة`,
            conversationId: conv.id,
            ...(isSales ? { link: `/dashboard/whatsapp?conversation=${encodeURIComponent(conv.id)}&channel=promptmaster` } : {}),
            event: 'whatsapp_escalation',
            includeAdmins: true,
          });

          escalatedToAi++;
        } else {
          // escalationAttempts >= 2: Already with AI or handled, just notify if needed
          if (data.escalationNotifiedAt) {
            const notifiedAt = (data.escalationNotifiedAt as Timestamp).toMillis();
            if (notifiedAt > Date.now() - 30 * 60 * 1000) continue;
          }

          const assignedMod = owner;
          const targetUids = onShiftMods.filter(uid => uid !== assignedMod);
          if (targetUids.length === 0 && !assignedMod) continue;

          await sendPushToUsers({
            userIds: [...(assignedMod ? [assignedMod] : []), ...targetUids],
            title: isSales ? '⏰ محادثة بدون رد · برومبت ماستر' : '⏰ محادثة بدون رد',
            body: `${clientName} مستنّي رد بقاله ${config.escalationMinutes}+ دقيقة`,
            conversationId: conv.id,
            ...(isSales ? { link: `/dashboard/whatsapp?conversation=${encodeURIComponent(conv.id)}&channel=promptmaster` } : {}),
            event: 'whatsapp_escalation',
            includeAdmins: true,
          });

          await conv.ref.update({ escalationNotifiedAt: Timestamp.now() });
          notified++;
        }
      }
    }

    return NextResponse.json({ 
      ok: true, 
      notified, 
      transferred, 
      escalatedToAi,
      onShiftCount: onShiftMods.length, 
      currentShift: shift 
    });
  } catch (err) {
    console.error('[shift-escalation] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
