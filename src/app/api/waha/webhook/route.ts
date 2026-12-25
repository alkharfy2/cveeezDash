import { persistHandoffMedia } from '@/lib/gateway/handoff-media';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { normalizeReachoutTimelock, persistReachoutTimelock } from '@/lib/gateway/waha-timelock';
import { safeErrorDetail, sanadLog } from '@/lib/sanad/redact';
import { optionalWhatsappCheckIn } from '@/lib/attendance/whatsapp-checkin-gate';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { NextRequest, NextResponse } from 'next/server';
import { after } from 'next/server';
import crypto from 'crypto';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { saveGatewayInboundMessage, updateGatewayMessageMedia, assignGatewayConversation, saveGatewayPhoneOutbound } from '@/lib/gateway/save';
import { downloadWahaMediaToR2 } from '@/lib/gateway/waha-client';
import { runSanadGatewayWorker } from '@/lib/gateway/sanad-bridge';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { recordSanadAck, sanadAckLevel } from '@/lib/sanad/gateway/acks';
import { cancelPendingForConversation } from '@/lib/gateway/campaign-replies';
import { generateAndSaveGatewaySuggestion } from '@/lib/gateway/gateway-ai';
import { classifyConversationIfDue } from '@/lib/whatsapp/classify-conversation';
import { transcribeAndStore, isAutoTranscribeDisabled } from '@/lib/transcribe-message';
import { isAttendanceSession, handleAttendanceInbound } from '@/lib/attendance/employee-checkin';
import { alertOnSessionTransition, isAttentionStatus } from '@/lib/gateway/session-alerts';
import type { WahaWebhookEnvelope, WahaMessagePayload } from '@/lib/types/gateway';

export const dynamic = 'force-dynamic';
// Give the after() work (R2 media download + AI draft LLM call) enough budget to finish post-200,
// else Vercel can reclaim the instance and silently drop it (Phase-4 review). Verify plan default.
export const maxDuration = 60;

// POST /api/waha/webhook — receives WAHA (unofficial WhatsApp gateway) webhooks.
// Separate from the Meta webhook (/api/whatsapp/webhook): different payload + HMAC scheme.
export async function POST(request: NextRequest) {
  // 1) raw body (needed for HMAC + JSON parse)
  const rawBody = await request.text();

  // 2) HMAC-SHA512 over the RAW body with a single global key (Phase-0 verified header names).
  // FAIL-CLOSED: this route writes to Firestore via the Admin SDK (bypassing rules). If the key
  // is not configured we REFUSE — never fall through unauthenticated (Phase-1 review C0).
  const HMAC_KEY = (process.env.WAHA_WEBHOOK_HMAC_KEY || '').trim();
  if (!HMAC_KEY) {
    console.error('[waha-webhook] WAHA_WEBHOOK_HMAC_KEY not configured — refusing (fail-closed)');
    return NextResponse.json({ error: 'gateway webhook not configured' }, { status: 503 });
  }
  {
    const provided = request.headers.get('x-webhook-hmac') || '';
    const expected = crypto.createHmac('sha512', HMAC_KEY).update(rawBody).digest('hex');
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      console.warn('[waha-webhook] invalid HMAC signature');
      return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
    }
  }

  // 3) parse
  let env: WahaWebhookEnvelope;
  try {
    env = JSON.parse(rawBody) as WahaWebhookEnvelope;
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const event = env.event;

  if (event === 'message.ack') {
    if (!parseGatewaySessions(process.env).has(env.session)) return NextResponse.json({ ok: true });
    const payload = env.payload as { id?: string; ack?: number; ackName?: string; timestamp?: number } | undefined;
    const level = sanadAckLevel(payload?.ack, payload?.ackName);
    if (!payload?.id || level === null) return NextResponse.json({ ok: true });
    try {
      await recordSanadAck({ db: getAdminDb() }, { session: env.session, providerMessageId: payload.id,
        level, atMs: typeof env.timestamp === 'number' ? env.timestamp : Date.now() });
    } catch {
      sanadLog.error('waha-webhook', 'sanad_ack_failed');
      return NextResponse.json({ error: 'processing' }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  // The attendance number can ALSO carry (light) customer traffic. Intercept ONLY a
  // known-employee check-in (handleAttendanceInbound returns handled=true for staff — a
  // recorded check-in, a help reply, or an ambiguous/not-tracked notice); every other
  // message (real customers, and any non-`message` event) FALLS THROUGH to the normal
  // gateway pipeline below, so the number keeps working as a customer channel.
  if (isAttendanceSession(env) && event === 'message') {
    const pay = env.payload as WahaMessagePayload | undefined;
    if (pay && pay.fromMe !== true && pay.isStatus !== true) {
      try {
        const r = await optionalWhatsappCheckIn(getAttendanceSettings, () =>
          handleAttendanceInbound(env as WahaWebhookEnvelope<WahaMessagePayload>, pay));
        if (r?.handled) return NextResponse.json({ ok: true, attendance: true });
        // not a staff check-in → fall through to the customer pipeline
      } catch (e) {
        console.error('[waha-webhook] attendance inbound error', safeErrorDetail(e));
        return NextResponse.json({ error: 'processing' }, { status: 500 });
      }
    }
  }

  // session.status → keep gateway_sessions live-status fresh (for the admin/inbox UI).
  if (event === 'session.status') {
    after(() => handleSessionStatus(env));
    return NextResponse.json({ ok: true });
  }

  // message.any carries BOTH directions. We use it ONLY for OUTBOUND-from-phone (fromMe): messages the
  // number's owner sends directly from the WhatsApp app. Inbound still comes via `message` (dedup makes
  // any overlap harmless). This is what surfaces phone-sent replies on the dashboard (Phase-6).
  if (event === 'message.any') {
    const pay = env.payload as WahaMessagePayload | undefined;
    if (pay?.fromMe !== true) return NextResponse.json({ ok: true, skipped: 'message.any:inbound' });
    let ores;
    try {
      ores = await saveGatewayPhoneOutbound(env as WahaWebhookEnvelope<WahaMessagePayload>);
    } catch {
      sanadLog.error('waha-webhook', 'outbound_save_failed');
      return NextResponse.json({ error: 'processing' }, { status: 500 });
    }
    if (ores.saved && !ores.duplicate && ores.needsMedia && !ores.sanad?.owned) {
      after(async () => {
        if (ores.sanad?.protected) {
          try { await persistHandoffMedia({ db: getAdminDb(), store: privateR2Store() }, ores.messageDocId!); } catch { sanadLog.error('waha-webhook', 'handoff_media_unavailable'); }
          return;
        }
        const stored = await downloadWahaMediaToR2(ores.channelNumberId!, ores.providerMessageId!, ores.mediaUrl!, ores.mediaMime!);
        if (stored) await updateGatewayMessageMedia(ores.messageDocId!, stored);
      });
    }
    return NextResponse.json(ores.saved ? { ok: true } : { ok: true, skipped: ores.reason });
  }

  // Phase 1 handles INBOUND `message` only (delivery = message.ack).
  if (event !== 'message') {
    return NextResponse.json({ ok: true, skipped: event });
  }

  // Save synchronously (before 200) so a failure returns 500 → WAHA retries (up to 15×) and we
  // don't silently lose the message. Media download is deferred to after() (slow).
  let res;
  try {
    res = await saveGatewayInboundMessage(env as WahaWebhookEnvelope<WahaMessagePayload>);
  } catch {
    sanadLog.error('waha-webhook', 'inbound_save_failed');
    return NextResponse.json({ error: 'processing' }, { status: 500 });
  }

  if (res.saved && !res.duplicate) {
    if (res.sanad?.control === 'stop') {
      try { await cancelPendingForConversation(res.conversationId); }
      catch { sanadLog.error('waha-webhook', 'sanad_stop_cancel_failed'); }
    }
    // Long enough for «كول سنتر» … «من الجيزة» typed as two messages to be read as one request.
    if (res.sanad?.workId) after(() => runSanadGatewayWorker(res.conversationId, { debounceMs: 3500 }));
  } else if (res.saved && res.duplicate && res.sanadWorkId) {
    try {
      const work = await getAdminDb().collection('sanad_gateway_work').doc(res.sanadWorkId).get();
      if (work.data()?.status === 'pending') after(() => runSanadGatewayWorker(res.conversationId, { debounceMs: 3500 }));
    } catch { sanadLog.error('waha-webhook', 'sanad_duplicate_work_failed'); }
  }

  // Sales keeps its existing post-processing for human-owned conversations.
  if (res.saved && !res.duplicate && !res.sanad?.owned) {
    const { channelNumberId, providerMessageId, messageDocId, mediaUrl, mediaMime, needsMedia, conversationId, brandId, messageType } = res;
    const triggerTsMs = (() => {
      const t = (env.payload as { timestamp?: number })?.timestamp;
      return t ? t * 1000 : Date.now();
    })();
    const isText = res.messageType === 'text' && !!res.text?.trim();
    const sanadControl = res.sanad?.protected && res.sanad.control;

    // ONE after() block running the post-200 work CONCURRENTLY. These four tasks are independent
    // (media fetch, AI draft, heat classification, distribution) and touch disjoint conversation
    // fields, so registering them as separate after() callbacks only risked keeping the instance
    // billable for the SUM of their durations instead of the slowest one. Each task swallows its
    // own error so one failure can't cancel its siblings.
    after(async () => {
      const guard = (label: string, p: Promise<unknown>) =>
        p.catch((e) => console.error(`[waha-webhook] post-200 ${label} failed (non-fatal)`, safeErrorDetail(e)));

      await Promise.all([
        needsMedia
          ? guard('media', (async () => {
              if (res.sanad?.protected) { await persistHandoffMedia({ db: getAdminDb(), store: privateR2Store() }, messageDocId); return; }
              const stored = await downloadWahaMediaToR2(channelNumberId, providerMessageId, mediaUrl, mediaMime);
              if (!stored) return;
              await updateGatewayMessageMedia(messageDocId, stored);
              // Voice notes: transcribe once the bytes are on R2. The gateway never did this, so
              // 📝 appeared under official-channel voice notes only — the whole reason half the
              // threads looked like they "lost" their transcripts.
              if (messageType === 'audio' && !isAutoTranscribeDisabled()) {
                await transcribeAndStore({
                  messagesCollection: 'gateway_messages',
                  messageDocId,
                  audioUrl: stored,
                  mimeType: mediaMime,
                  conversationsCollection: 'gateway_conversations',
                  conversationId,
                  messageTsMs: triggerTsMs,
                });
              }
            })())
          : null,
        // AI co-pilot draft (Phase 3): brand-gated + cost-guarded internally. The triggering message
        // time lets a burst coalesce to the latest message (no per-message LLM spend).
        !sanadControl ? guard('suggestion', generateAndSaveGatewaySuggestion(conversationId, messageDocId, brandId, channelNumberId, triggerTsMs)) : null,
        // Client heat classification (hot/warm/cold/urgent) so the inbox heat filter works on
        // gateway too. Throttled + kill-switch inside the helper; runs for all brands (not only
        // AI-enabled ones), and marks an urgent conversation with the «عاجل» tag. Text-gated
        // like the official/messenger paths — media-only inbound has no history to classify.
        isText && !sanadControl ? guard('classify', classifyConversationIfDue(conversationId, 'gateway_conversations', 'gateway_messages')) : null,
        // Per-brand auto-distribution (Phase-6): assign the conversation to a moderator allowed on
        // this brand (once). Idempotent — skips if already assigned; settings gate it internally.
        guard('assign', assignGatewayConversation(conversationId, brandId)),
        // ردود الحملات: نسب الرد للحملة + احترام «قف» فورًا.
        // بيشتغل على **كل** رسالة واردة، مش بس اللي جاتلها حملة — طلب الإيقاف
        // حق للعميل في أي وقت، والتأخير في تنفيذه هو اللي بيحوّله لبلاغ.
        isText
          ? guard('campaign-reply', (async () => {
              const { handleCampaignInbound } = await import('@/lib/gateway/campaign-replies');
              const outcome = await handleCampaignInbound({ conversationId, text: res.text ?? null, inboundAtMs: triggerTsMs });
              if (!outcome.optedOut || !outcome.confirmationText) return;
              // تأكيد قصير واحد. مش «رد آلي» على العموم — ده إقرار باستلام طلب
              // الإيقاف، وهو اللي بيمنع العميل يروح يضغط «بلاغ» بدل ما يستنى.
              const { sendWahaText } = await import('@/lib/gateway/waha-client');
              const { saveGatewayOutboundMessage } = await import('@/lib/gateway/save');
              const { gatewaySendAddress } = await import('@/lib/gateway/normalize');
              const address = gatewaySendAddress({ clientPhone: res.customerPhone, clientLid: res.customerLid });
              if (!address) return;
              const mid = await sendWahaText(channelNumberId, address, outcome.confirmationText);
              await saveGatewayOutboundMessage({
                session: channelNumberId,
                brandId,
                customerPhone: res.customerPhone,
                customerLid: res.customerLid ?? null,
                conversationId,
                text: outcome.confirmationText,
                providerMessageId: mid || '',
                sentBy: 'campaign-system',
                sentByName: 'تأكيد إيقاف الرسايل',
              });
            })())
          : null,
      ]);
    });
  }

  return NextResponse.json(res.saved ? { ok: true } : { ok: true, skipped: res.reason });
}

async function handleSessionStatus(env: WahaWebhookEnvelope): Promise<void> {
  const session = env.session;
  if (!session) return;
  const payload = env.payload as { status?: string } | undefined;
  const status = payload?.status ?? null;
  const reachoutTimelock = normalizeReachoutTimelock(payload) ?? normalizeReachoutTimelock({ me: env.me });
  // A dead number needs an admin: FAILED/STOPPED (re-start / re-link) and SCAN_QR_CODE — the
  // status WhatsApp leaves a number in after it logs the linked device out. That last one was
  // NOT flagged before, so a number that dropped at 4am read as "fine" on the numbers page while
  // every reply on it failed (number 63, 19-Sep-2026).
  const needsAttention = isAttentionStatus(status);
  if (needsAttention) {
    sanadLog.warn('waha-webhook', status === 'PASSKEY_REQUIRED' ? 'session_passkey_required' : 'session_needs_attention');
  }
  // Alert admins on the WORKING → down transition (and once on recovery). Reads the previous
  // status BEFORE the write below so the transition is visible; no-op on repeats.
  try {
    if (reachoutTimelock) await persistReachoutTimelock(getAdminDb(), session, reachoutTimelock, Date.now());
    await alertOnSessionTransition(session, status);
    await getAdminDb().collection('gateway_sessions').doc(session).set(
      {
        name: session,
        status,
        jid: env.me?.id ?? null,
        needsAttention,
        lastSeenAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      },
      { merge: true },
    );
  } catch {
    sanadLog.error('waha-webhook', 'session_status_update_failed');
  }
}
