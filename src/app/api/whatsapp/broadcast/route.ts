import { NextRequest, NextResponse } from 'next/server';
import { requireOperatorOrSecret } from "@/lib/api-auth";
import { sendTemplateMessage, uploadMedia } from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import {
  createBroadcast,
  getBroadcasts,
  getBroadcast,
  updateBroadcast,
  updateBroadcastStatus,
  getTargetClients,
  getTargetConversations,
  isConversationSegment,
  isHandoffOnlySegment,
  getOptouts,
  getRecentlyMessagedPhones,
  getPerFilterMessagedPhones,
  saveRecipientsBatched,
  getRecipients,
  getPendingRecipients,
  updateRecipientStatus,
  incrementBroadcastStat,
  estimateCost,
  getAllOptouts,
  removeOptout,
} from '@/lib/broadcast-service';
import type { BroadcastConversationSegment } from '@/lib/types';
import { Timestamp } from 'firebase-admin/firestore';

// GET /api/whatsapp/broadcast — list broadcasts or get single broadcast + recipients
export async function GET(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const { searchParams } = new URL(request.url);
    const broadcastId = searchParams.get('id');
    const action = searchParams.get('action');

    // Get optouts list
    if (action === 'optouts') {
      const optouts = await getAllOptouts();
      return NextResponse.json({ optouts });
    }

    // Preview audience count
    if (action === 'preview') {
      const audienceType = searchParams.get('audienceType') as string;
      const source = searchParams.get('source');
      const recencyDaysStr = searchParams.get('recencyDays');
      const customFilterStr = searchParams.get('customFilter');
      const customFilter = customFilterStr ? JSON.parse(customFilterStr) : undefined;

      // Non-buyer conversation segments (re-engagement / win-back)
      if (source === 'conversations' || isConversationSegment(audienceType)) {
        try {
          const recencyDays = recencyDaysStr ? parseInt(recencyDaysStr, 10) : undefined;
          const targets = await getTargetConversations(
            audienceType as BroadcastConversationSegment,
            recencyDays ? { recencyDays } : undefined
          );
          const optouts = await getOptouts();
          const recentlyMessaged = await getRecentlyMessagedPhones();
          const perFilterMessaged = await getPerFilterMessagedPhones(audienceType);

          let aiExcluded = 0;       // handled by the AI smart-follow-up engine (in-window)
          let optedOutExcluded = 0;
          let recentExcluded = 0;
          let eligible = 0;         // out-of-window, sendable via marketing template

          for (const t of targets) {
            if (optouts.has(t.phone)) { optedOutExcluded++; continue; }
            if (t.inWindow || t.aiOwned) { aiExcluded++; continue; }
            if (recentlyMessaged.has(t.phone)) { recentExcluded++; continue; }
            if (perFilterMessaged.has(t.phone)) { recentExcluded++; continue; }
            eligible++;
          }

          return NextResponse.json({
            audienceSource: 'conversations',
            totalClients: targets.length,
            eligibleCount: eligible,
            excludedOptout: optedOutExcluded,
            excludedRecent: recentExcluded,
            excludedInWindowAi: aiExcluded,
            estimatedCost: estimateCost(eligible),
          });
        } catch (err) {
          console.error('conversation preview error:', err);
          return NextResponse.json({
            audienceSource: 'conversations',
            totalClients: 0, eligibleCount: 0, excludedOptout: 0,
            excludedRecent: 0, excludedInWindowAi: 0, estimatedCost: 0,
          });
        }
      }

      let clients;
      try {
        clients = await getTargetClients(
          audienceType as 'all_clients' | 'recent_3months' | 'vip_only' | 'ats_only' | 'custom',
          customFilter
        );
      } catch (err) {
        console.error('getTargetClients error:', err);
        // Return zero counts instead of failing
        return NextResponse.json({
          totalClients: 0,
          eligibleCount: 0,
          excludedOptout: 0,
          excludedRecent: 0,
          estimatedCost: 0,
        });
      }

      let optouts: Set<string>;
      let recentlyMessaged: Set<string>;
      let perFilterMessaged: Set<string>;
      try {
        optouts = await getOptouts();
        recentlyMessaged = await getRecentlyMessagedPhones();
        perFilterMessaged = await getPerFilterMessagedPhones(audienceType);
      } catch (err) {
        console.error('getOptouts/getRecentlyMessagedPhones error:', err);
        optouts = new Set();
        recentlyMessaged = new Set();
        perFilterMessaged = new Set();
      }

      const eligible = clients.filter(c => {
        const phone = normalizePhoneForWA((c.phone || c.whatsapp || ''));
        return !optouts.has(phone) && !recentlyMessaged.has(phone) && !perFilterMessaged.has(phone);
      });

      const excludedOptout = clients.length - eligible.length;

      return NextResponse.json({
        totalClients: clients.length,
        eligibleCount: eligible.length,
        excludedOptout,
        excludedRecent: clients.filter(c => {
          const phone = normalizePhoneForWA((c.phone || c.whatsapp || ''));
          return recentlyMessaged.has(phone) || perFilterMessaged.has(phone);
        }).length,
        estimatedCost: estimateCost(eligible.length),
      });
    }

    // Single broadcast with recipients
    if (broadcastId) {
      const broadcast = await getBroadcast(broadcastId);
      if (!broadcast) {
        return NextResponse.json({ error: 'الحملة غير موجودة' }, { status: 404 });
      }
      const recipients = await getRecipients(broadcastId);
      return NextResponse.json({ broadcast, recipients });
    }

    // List all broadcasts
    const broadcasts = await getBroadcasts();
    return NextResponse.json({ broadcasts });
  } catch (error) {
    console.error('Broadcast GET error:', error);
    return NextResponse.json(
      { error: 'خطأ في جلب البيانات' },
      { status: 500 }
    );
  }
}

// POST /api/whatsapp/broadcast — create or execute broadcast
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const body = await request.json();
    const { action } = body;

    // Create a new broadcast
    if (action === 'create') {
      const { name, templateName, templateLanguage, templateComponents, targetAudience, createdBy, headerMediaUrl, limit } = body;

      if (!name || !templateName || !templateLanguage || !targetAudience?.type || !createdBy) {
        return NextResponse.json(
          { error: 'جميع الحقول مطلوبة: name, templateName, templateLanguage, targetAudience, createdBy' },
          { status: 400 }
        );
      }

      // Handoff-only segments (hot/ready-to-buy) are routed to a human via the Queue page, not bulk-sent.
      if (isHandoffOnlySegment(targetAudience.type)) {
        return NextResponse.json(
          { error: 'الشريحة دي للتحويل لموظف من صفحة الطابور — مش بتتبعت كحملة جماعية' },
          { status: 400 }
        );
      }

      // Cap validation: N = 0 is blocked before creating any broadcast doc.
      if (typeof limit === 'number' && !Number.isNaN(limit) && limit <= 0) {
        return NextResponse.json(
          { error: 'حدد عدد مستلمين أكبر من 0' },
          { status: 400 }
        );
      }

      const broadcast = await createBroadcast({
        name,
        templateName,
        templateLanguage,
        templateComponents,
        targetAudience,
        createdBy,
        headerMediaUrl,
      });

      // Fetch and save recipients — from conversations (non-buyers) or clients (buyers).
      // Exclusions applied: optout ∪ global-14d (getRecentlyMessagedPhones) ∪ per-filter-30d
      // (getPerFilterMessagedPhones). The per-filter set naturally excludes only
      // sent/delivered/read/replied — 131053-failed sends do NOT consume the slot.
      const optouts = await getOptouts();
      const recentlyMessaged = await getRecentlyMessagedPhones();
      const perFilterMessaged = await getPerFilterMessagedPhones(targetAudience.type);

      let eligibleAll: Array<{ clientId: string; clientName: string; clientPhone: string }>;

      if (targetAudience.source === 'conversations' || isConversationSegment(targetAudience.type)) {
        // Non-buyer segment: send marketing template ONLY to out-of-window, non-AI-owned leads.
        // order:'asc' keeps the OLDEST matches inside the CONVERSATION_SCAN_LIMIT cap.
        const targets = await getTargetConversations(
          targetAudience.type as BroadcastConversationSegment,
          targetAudience.recencyDays
            ? { recencyDays: targetAudience.recencyDays, order: 'asc' }
            : { order: 'asc' }
        );
        const eligibleTargets = targets
          .filter(t => !t.inWindow && !t.aiOwned && !optouts.has(t.phone) && !recentlyMessaged.has(t.phone) && !perFilterMessaged.has(t.phone))
          // Defensive oldest-first sort (the query already orders asc, but filter preserves order).
          .sort((a, b) => a.lastMessageAtMs - b.lastMessageAtMs);
        eligibleAll = eligibleTargets
          .map(t => ({ clientId: t.id, clientName: t.name, clientPhone: t.phone }));
      } else {
        // getTargetClients already sorts oldest-first (lastTaskDate asc, createdAt fallback).
        const clients = await getTargetClients(targetAudience.type, targetAudience.customFilter);
        eligibleAll = clients
          .filter(c => {
            const phone = normalizePhoneForWA((c.phone || c.whatsapp || ''));
            return phone.length >= 10 && !optouts.has(phone) && !recentlyMessaged.has(phone) && !perFilterMessaged.has(phone);
          })
          .map(c => ({
            clientId: c.id,
            clientName: c.name || 'بدون اسم',
            clientPhone: normalizePhoneForWA((c.phone || c.whatsapp || '')),
          }));
      }

      if (eligibleAll.length === 0) {
        return NextResponse.json(
          { error: 'لا يوجد عملاء مؤهلين للإرسال' },
          { status: 400 }
        );
      }

      // Apply the recipient cap: send to the FIRST N ordered OLDEST-FIRST.
      // Clamp N to [1, availableAfterExclusion]; undefined → send to all (current behavior).
      const cap = typeof limit === 'number' && !Number.isNaN(limit)
        ? Math.min(Math.floor(limit), eligibleAll.length)
        : eligibleAll.length;
      const eligible = cap < eligibleAll.length ? eligibleAll.slice(0, cap) : eligibleAll;

      await saveRecipientsBatched(broadcast.id, eligible);
      await updateBroadcast(broadcast.id, {
        'stats.totalRecipients': eligible.length,
        estimatedCost: estimateCost(eligible.length),
      });

      return NextResponse.json({
        broadcast: { ...broadcast, stats: { ...broadcast.stats, totalRecipients: eligible.length } },
        recipientCount: eligible.length,
        estimatedCost: estimateCost(eligible.length),
      });
    }

    // Execute/send a broadcast
    if (action === 'send') {
      const { broadcastId } = body;
      if (!broadcastId) {
        return NextResponse.json({ error: 'broadcastId مطلوب' }, { status: 400 });
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const broadcast = await getBroadcast(broadcastId) as any;
      if (!broadcast) {
        return NextResponse.json({ error: 'الحملة غير موجودة' }, { status: 404 });
      }
      if (broadcast.status !== 'draft' && broadcast.status !== 'paused') {
        if (broadcast.status === 'sending') {
          // Recovery: if stuck in 'sending' for > 10 minutes (Vercel timeout/crash),
          // allow re-send. A rapid double-click (within 10 min) is still blocked.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const sa: any = broadcast.startedAt;
          const startedAtMs = sa?.toMillis?.() ?? (sa?._seconds ? sa._seconds * 1000 : (sa?.seconds ? sa.seconds * 1000 : 0));
          const isStale = startedAtMs > 0 && (Date.now() - startedAtMs) > 10 * 60 * 1000;
          if (!isStale) {
            return NextResponse.json(
              { error: 'الحملة قيد الإرسال بالفعل — لا يمكن إرسالها مرتين' },
              { status: 409 }
            );
          }
          // Stale: fall through to re-send (recovery)
        } else {
          return NextResponse.json(
            { error: `لا يمكن إرسال حملة بحالة: ${broadcast.status}` },
            { status: 400 }
          );
        }
      }

      await updateBroadcastStatus(broadcastId, 'sending', {
        startedAt: Timestamp.now(),
      });

      // Get pending recipients
      const recipients = await getPendingRecipients(broadcastId);
      if (recipients.length === 0) {
        await updateBroadcastStatus(broadcastId, 'completed', {
          completedAt: Timestamp.now(),
        });
        return NextResponse.json({ message: 'لا يوجد مستلمين معلقين', status: 'completed' });
      }

      // Upload header media to Meta ONCE (not per recipient)
      const headerMediaUrl = (broadcast.headerMediaUrl as string | undefined) || undefined;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const hasMediaHeader = (broadcast.templateComponents || []).some((c: any) =>
        (c.type || '').toUpperCase() === 'HEADER' &&
        ['IMAGE', 'VIDEO', 'DOCUMENT'].includes((c.format || '').toUpperCase())
      );

      let headerMediaId: string | undefined;
      if (hasMediaHeader) {
        if (!headerMediaUrl || !headerMediaUrl.startsWith('http')) {
          // Fail loud: a relative/empty URL means Meta cannot fetch the header → guaranteed
          // async 131053 per recipient. Abort before burning cost on every recipient.
          console.error('[broadcast] header media URL missing or not absolute:', headerMediaUrl || '(empty)');
          await updateBroadcastStatus(broadcastId, 'failed', {
            pauseReason: 'header_media_upload_failed',
          });
          return NextResponse.json({
            error: 'الحملة متوقفة: رابط صورة الهيدر غير صالح — تأكد من إعداد NEXT_PUBLIC_R2_PUBLIC_URL والوصول العام للـbucket',
            status: 'failed',
          }, { status: 400 });
        }
        try {
          const resp = await fetch(headerMediaUrl);
          if (!resp.ok) throw new Error(`fetch failed: ${resp.status}`);
          const buf = Buffer.from(await resp.arrayBuffer());
          const contentType = resp.headers.get('content-type') || 'image/jpeg';
          headerMediaId = await uploadMedia(buf, contentType, 'header');
        } catch (e) {
          // Fail-fast: NO silent link fallback. A broken link handed to Meta guarantees a
          // 131053 failure for every recipient. Abort instead of burning cost.
          console.error('[broadcast] header media upload to Meta failed — aborting (no link fallback):', e);
          await updateBroadcastStatus(broadcastId, 'failed', {
            pauseReason: 'header_media_upload_failed',
          });
          return NextResponse.json({
            error: 'الحملة متوقفة: فشل رفع صورة الهيدر إلى Meta — تعذّر الإرسال',
            status: 'failed',
          }, { status: 400 });
        }
      }

      console.log('[broadcast] media header', { hasMediaHeader, headerMediaUrl, uploadedMediaId: headerMediaId });

      const batchSize = broadcast.batchSize || 20;
      const batchDelay = (broadcast.batchDelaySeconds || 5) * 1000;
      let totalSent = 0;
      let totalFailed = 0;
      let blocked = 0;

      // Process in batches
      for (let i = 0; i < recipients.length; i += batchSize) {
        // Check if broadcast was paused by admin
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const current = await getBroadcast(broadcastId) as any;
        if (current?.status === 'paused') {
          return NextResponse.json({ message: 'الحملة متوقفة', status: 'paused' });
        }

        const batch = recipients.slice(i, i + batchSize);
        const batchNum = Math.floor(i / batchSize) + 1;
        await updateBroadcast(broadcastId, { currentBatch: batchNum });

        for (const recipient of batch) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const r = recipient as any;
          try {
            // Build template components with client-specific data
            const components = buildComponents(
              broadcast.templateComponents || [],
              r.clientName,
              r.clientPhone,
              headerMediaUrl,
              headerMediaId
            );

            const wamid = await sendTemplateMessage(
              r.clientPhone,
              broadcast.templateName,
              broadcast.templateLanguage,
              components
            );

            // Save to whatsapp_messages & whatsapp_conversations for chat visibility
            const templateBody = (broadcast.templateComponents || [])
              .find((c: { type: string }) => c.type?.toUpperCase() === 'BODY');
            let messageText = templateBody?.text || broadcast.templateName;
            // Replace {{1}} with client name
            messageText = messageText.replace(/\{\{1\}\}/, r.clientName);

            await saveOutboundMessage({
              to: r.clientPhone,
              type: 'template',
              content: {
                text: messageText,
                templateName: broadcast.templateName,
                ...(headerMediaUrl ? { mediaUrl: headerMediaUrl } : {}),
              },
              waMessageId: wamid,
              sentBy: broadcast.createdBy || 'broadcast',
              automated: true, // campaign blast — the uid is who QUEUED it, not who replied
              ...(broadcast.name ? { campaignName: broadcast.name } : {}),
            });

            await updateRecipientStatus(broadcastId, r.id, 'sent', {
              messageId: wamid,
              sentAt: Timestamp.now(),
            });
            await incrementBroadcastStat(broadcastId, 'sent');
            totalSent++;
          } catch (error) {
            const errMsg = error instanceof Error ? error.message : 'Unknown error';
            const errorCode = extractErrorCode(errMsg);

            // Template paused/disabled — stop entire campaign
            if (errorCode === 131051 || errorCode === 368) {
              await updateBroadcastStatus(broadcastId, 'paused', {
                pauseReason: errorCode === 131051
                  ? 'template_paused'
                  : 'account_blocked',
              });
              return NextResponse.json({
                message: `الحملة متوقفة: ${errorCode === 131051 ? 'Template متوقف من Meta' : 'الحساب محظور مؤقتاً'}`,
                status: 'paused',
                sent: totalSent,
                failed: totalFailed,
              });
            }

            await updateRecipientStatus(broadcastId, r.id, 'failed', {
              errorCode,
              errorMessage: errMsg,
            });
            await incrementBroadcastStat(broadcastId, 'failed');
            totalFailed++;

            // Track blocks for auto-pause
            if (errorCode === 131026) {
              blocked++;
              await incrementBroadcastStat(broadcastId, 'blocked');
            }
          }
        }

        // Check block rate
        const totalProcessed = totalSent + totalFailed;
        if (totalProcessed > 0 && (blocked / totalProcessed) > 0.05) {
          await updateBroadcastStatus(broadcastId, 'paused', {
            pauseReason: 'high_block_rate',
          });
          return NextResponse.json({
            message: 'الحملة متوقفة: نسبة Block أعلى من 5%',
            status: 'paused',
            sent: totalSent,
            failed: totalFailed,
            blocked,
          });
        }

        // Delay between batches (skip on last batch)
        if (i + batchSize < recipients.length) {
          await new Promise(resolve => setTimeout(resolve, batchDelay));
        }
      }

      // Mark as completed — compute actual cost from cumulative sent stat  
      const finalBroadcast = await getBroadcast(broadcastId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cumulativeSent = (finalBroadcast as any)?.stats?.sent || totalSent;
      await updateBroadcastStatus(broadcastId, 'completed', {
        completedAt: Timestamp.now(),
        actualCost: cumulativeSent * 0.85,
      });

      return NextResponse.json({
        message: 'تم إرسال الحملة بنجاح',
        status: 'completed',
        sent: totalSent,
        failed: totalFailed,
      });
    }

    // Pause a broadcast
    if (action === 'pause') {
      const { broadcastId } = body;
      await updateBroadcastStatus(broadcastId, 'paused', {
        pauseReason: 'manual',
      });
      return NextResponse.json({ message: 'تم إيقاف الحملة' });
    }

    return NextResponse.json({ error: 'action غير صالح' }, { status: 400 });
  } catch (error) {
    console.error('Broadcast POST error:', error);
    const errMsg = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: `خطأ في تنفيذ العملية: ${errMsg}` },
      { status: 500 }
    );
  }
}

// DELETE /api/whatsapp/broadcast — remove optout
export async function DELETE(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const { searchParams } = new URL(request.url);
    const phone = searchParams.get('phone');
    if (!phone) {
      return NextResponse.json({ error: 'phone مطلوب' }, { status: 400 });
    }
    await removeOptout(phone, op.uid);
    return NextResponse.json({ message: 'تم إزالة الرقم من قائمة الإلغاء' });
  } catch (error) {
    console.error('Broadcast DELETE error:', error);
    return NextResponse.json({ error: 'خطأ' }, { status: 500 });
  }
}

// ====== Helpers ======

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildComponents(templateComponents: any[], clientName: string, _clientPhone: string, headerMediaUrl?: string, headerMediaId?: string): any[] {
  if (!templateComponents || templateComponents.length === 0) return [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sendComponents: any[] = [];

  for (const comp of templateComponents) {
    const compType = (comp.type || '').toUpperCase();

    // Handle HEADER with media (IMAGE, VIDEO, DOCUMENT) or TEXT placeholders
    if (compType === 'HEADER') {
      const format = (comp.format || '').toUpperCase();
      // Media headers: use ONLY the uploaded Meta media id. The link fallback is removed
      // intentionally — a broken/non-public link guarantees async 131053 per recipient.
      // The fail-fast guard in the send path ensures headerMediaId is present by the time
      // we get here; this skip is defense-in-depth.
      if (format === 'IMAGE') {
        if (headerMediaId) {
          sendComponents.push({
            type: 'header',
            parameters: [{ type: 'image', image: { id: headerMediaId } }],
          });
        }
      } else if (format === 'VIDEO') {
        if (headerMediaId) {
          sendComponents.push({
            type: 'header',
            parameters: [{ type: 'video', video: { id: headerMediaId } }],
          });
        }
      } else if (format === 'DOCUMENT') {
        if (headerMediaId) {
          sendComponents.push({
            type: 'header',
            parameters: [{ type: 'document', document: { id: headerMediaId } }],
          });
        }
      }
      if (format === 'TEXT' && comp.text) {
        const headerMatches = comp.text.match(/\{\{\d+\}\}/g);
        if (headerMatches && headerMatches.length > 0) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const params: any[] = headerMatches.map(() => ({ type: 'text', text: clientName || 'عميل' }));
          sendComponents.push({ type: 'header', parameters: params });
        }
      }
    }

    if (compType === 'BODY') {
      // Count {{1}}, {{2}}, etc. placeholders in the body text
      const text = comp.text || '';
      const matches = text.match(/\{\{\d+\}\}/g);
      if (matches && matches.length > 0) {
        // Build parameters — first param is always client name
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const parameters: any[] = matches.map((_: string, index: number) => {
          if (index === 0) return { type: 'text', text: clientName };
          return { type: 'text', text: '' }; // placeholder for additional params
        });
        sendComponents.push({ type: 'body', parameters });
      }
    }

    // Handle BUTTONS (quick_reply type needs index + payload)
    if (compType === 'BUTTONS' && Array.isArray(comp.buttons)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      comp.buttons.forEach((btn: any, idx: number) => {
        if (btn.type === 'QUICK_REPLY') {
          sendComponents.push({
            type: 'button',
            sub_type: 'quick_reply',
            index: String(idx),
            parameters: [{ type: 'payload', payload: btn.text || '' }],
          });
        }
      });
    }
  }

  return sendComponents;
}

function normalizePhoneForWA(phone: string): string {
  let cleaned = phone.replace(/[^0-9]/g, '');
  // Egyptian numbers: convert 01xxxxxxxxx to 201xxxxxxxxx
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    cleaned = '2' + cleaned;
  }
  return cleaned;
}

function extractErrorCode(errMsg: string): number {
  const match = errMsg.match(/code:\s*(\d+)/);
  return match ? parseInt(match[1], 10) : 0;
}
