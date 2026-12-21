import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { RecipientSuppressed } from '@/lib/gateway/suppression';
import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { sendCustomerWahaText } from '@/lib/gateway/customer-send';
import { saveGatewayOutboundMessage, type GatewayOutboundQuote } from '@/lib/gateway/save';
import { normalizePhoneForConversationId, gatewaySendAddress } from '@/lib/gateway/normalize';
import { findLiveSessionForLabel, isSessionUnusableError, describeUnusableSession } from '@/lib/gateway/session-heal';
import { isAlreadyExistsError, toOperatorErrorMessage } from '@/lib/firestore-errors';
import { canSeeConversation, type OwnableConversation } from '@/lib/whatsapp/ownership';
import { canAccessConversationBrand, conversationBrand } from '@/lib/whatsapp/brand-access';
import { resolveSanadRuntime, SANAD_RUNTIME_DOC } from '@/lib/sanad/config';
import { readCustomerKill } from '@/lib/sanad/safety/kill';
import { conversationIdFor } from '@/lib/sanad/funnel/ids';
import { gatewayErasureActive, type GatewaySanadField } from '@/lib/sanad/gateway/ownership';

export const dynamic = 'force-dynamic';
export const maxDuration = 30; // WAHA seen+typing+send can take a few seconds (Phase-2 review M6)

async function resolveReply(conversationId: string, id: unknown): Promise<{ replyTo?: string; quote?: GatewayOutboundQuote }> {
  if (typeof id !== 'string' || !id.startsWith('waha:') || id.length > 300 || id.includes('/')) return {};
  try {
    const snap = await getAdminDb().collection('gateway_messages').doc(id).get();
    const target = snap.data();
    if (!snap.exists || target?.conversationId !== conversationId) return {};

    const providerId = target.providerMessageId;
    const replyTo = typeof providerId === 'string' && providerId.trim() && !providerId.startsWith('local_')
      ? providerId : undefined;
    // Private targets can still be quoted on WhatsApp, but never copied into the mirror.
    if (target.privacy === 'sanad') return { replyTo };
    const preview = target.content?.text || target.content?.caption;
    const direction = target.direction;
    return {
      replyTo,
      quote: {
        replyToMessageId: id,
        ...(typeof preview === 'string' && preview ? { replyToPreview: preview.slice(0, 200) } : {}),
        ...(direction === 'inbound' || direction === 'outbound' ? { replyToDirection: direction } : {}),
      },
    };
  } catch (e) {
    console.error('[waha-send] quote lookup failed', safeErrorDetail(e));
    return {};
  }
}

// POST /api/waha/send — moderator sends an outbound text on a gateway conversation.
// SECURITY (Phase-2 review C0): the sending number, destination and brand are derived from the
// EXISTING gateway_conversations doc — NOT from client input — so an operator cannot craft an
// arbitrary `${session}__${phone}` to impersonate another brand's number or originate spam.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request, { checkRevoked: true });
  if (auth instanceof NextResponse) return auth;
  if (!can(auth.access ?? auth, 'inbox.view')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  let body: { conversationId?: string; content?: { text?: string }; idempotencyKey?: string; replyToMessageId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const conversationId = String(body.conversationId || '');
  const text = String(body?.content?.text || '').trim();
  if (!conversationId) return NextResponse.json({ error: 'conversationId required' }, { status: 400 });
  if (!text) return NextResponse.json({ error: 'empty text' }, { status: 400 });
  if (text.length > 4096) return NextResponse.json({ error: 'text too long' }, { status: 400 });

  // Load the conversation — it MUST already exist. This is the authorization anchor: operators can
  // only reply to inbound gateway threads, never originate arbitrary outbound.
  const convRef = getAdminDb().collection('gateway_conversations').doc(conversationId);
  let convSnap;
  try {
    convSnap = await convRef.get();
  } catch (e) {
    // Uncaught, this threw the whole handler into a non-JSON 500, so the inbox fell back to its
    // generic "الرسالة لم تُرسل" and a quota outage looked identical to a bad conversation id.
    console.error('[waha-send] conversation lookup failed', safeErrorDetail(e));
    return NextResponse.json(
      { error: toOperatorErrorMessage(e, 'تعذّر قراءة المحادثة — حاول تاني') },
      { status: 503 },
    );
  }
  if (!convSnap.exists) {
    return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
  }
  const conv = convSnap.data() as OwnableConversation & {
    channelNumberId?: string; clientPhone?: string | null; clientLid?: string | null;
    brandId?: string; channelNumberDisplay?: string; optedOut?: boolean; sanad?: GatewaySanadField;
  };

  if (!canSeeConversation({ ...conv, channel: 'gateway' }, auth)
    || !canAccessConversationBrand({ ...auth.access, uid: auth.uid, role: auth.role },
      conversationBrand('gateway', conv.brandId), conv)) {
    return NextResponse.json({ error: 'مش مسموح لك ترد على المحادثة دي' }, { status: 403 });
  }
  const suppressed = await suppressionResponse({ collection: 'gateway_conversations', conversationId });
  if (suppressed) return suppressed;
  // Human takeover and handoff replies remain allowed; only the customer's safety barriers apply.
  if (conv.sanad) {
    const sanad = conv.sanad;
    // Only this authenticated, one-to-one text route permits an admin to answer
    // an erasure request. Never clear the erasure clocks or override a separate STOP.
    if (sanad.stage === 'erased' || gatewayErasureActive(sanad)) {
      const staff = auth.role === 'admin'
        ? (await getAdminDb().collection('users').doc(auth.uid).get()).data() : null;
      if (staff?.role !== 'admin' || staff.isActive === false) {
        return NextResponse.json({ error: 'العميل طلب مسح بياناته من سند. الرد اليدوي متاح للأدمن فقط.' }, { status: 409 });
      }
      if (sanad.stopped || sanad.stage === 'stopped' || sanad.stopRequestedAtMs != null || sanad.stopInboundAtMs != null || conv.optedOut) {
        return NextResponse.json({ error: 'العميل طلب إيقاف الرسائل.' }, { status: 409 });
      }
    }
    try {
      const db = getAdminDb();
      // Staff replies remain possible while automation is disabled/dry, but a kill still applies.
      const runtimeDoc = await db.doc(SANAD_RUNTIME_DOC).get();
      if (resolveSanadRuntime(process.env, runtimeDoc.data() ?? null).killed
        || await readCustomerKill(db, sanad.convId || conversationIdFor('gateway', conversationId))) {
        return NextResponse.json({ error: 'مينفعش نبعت رسالة — الإرسال من سند موقوف للأمان' }, { status: 409 });
      }
    } catch (e) {
      console.error('[waha-send] Sanad safety lookup failed', safeErrorDetail(e));
      return NextResponse.json(
        { error: toOperatorErrorMessage(e, 'تعذّر التحقق من أمان الإرسال — حاول تاني') },
        { status: 503 },
      );
    }
  }

  const session = String(conv.channelNumberId || '');
  // الرقم لو موجود، وإلا عنوان الـlid — عملاء واتساب اللي WAHA مش كاشف رقمهم
  // محادثتهم مفتوحة على الـlid، والرد لازم يمشي على نفس العنوان.
  const address = gatewaySendAddress(conv);
  const phone = normalizePhoneForConversationId(conv.clientPhone);
  if (!session || !address) {
    return NextResponse.json({ error: 'conversation missing session/phone' }, { status: 422 });
  }
  const brandId = conv.brandId || 'unknown';

  // Idempotency: a client retry (or apiFetch re-send) reuses the same key → we send exactly once.
  // A create()-lock is atomic; ALREADY_EXISTS means the first attempt already sent it.
  //
  // ONLY ALREADY_EXISTS may be reported as success. A bare `catch` here treated EVERY Firestore
  // failure as "already sent": during a quota outage the lock could not be written, the route
  // returned ok:true, and the inbox showed the message as delivered — while nothing was ever sent
  // to WhatsApp. Silent loss on the one channel where the moderator had no way to notice.
  const idempotencyKey = String(body.idempotencyKey || '').trim();
  if (idempotencyKey) {
    try {
      await getAdminDb()
        .collection('gateway_send_locks')
        .doc(idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100) || 'x')
        .create({ conversationId, at: Timestamp.now() });
    } catch (e) {
      if (isAlreadyExistsError(e)) {
        return NextResponse.json({ ok: true, duplicate: true });
      }
      console.error('[waha-send] idempotency lock failed — refusing to send', safeErrorDetail(e));
      return NextResponse.json(
        { error: toOperatorErrorMessage(e, 'تعذّر تأمين الإرسال — حاول تاني') },
        { status: 503 },
      );
    }
  }

  const { replyTo, quote } = await resolveReply(conversationId, body.replyToMessageId);
  const sendOptions = replyTo ? { replyTo } : undefined;
  let messageId: string | null = null;
  let sentSession = session;
  try {
    messageId = await sendCustomerWahaText({ collection: 'gateway_conversations', conversationId }, session, address, text, sendOptions);
  } catch (e) {
    if (e instanceof RecipientSuppressed) return NextResponse.json({ error: e.message, code: e.code }, { status: 409 });
    // Deleting + re-adding a number mints a NEW random session name, but every existing conversation
    // still carries the OLD one in its doc id — so WAHA answers 422 "Session ... does not exist" and
    // EVERY reply on that number's whole history fails. This happened to number 63 (325 threads) and
    // read as a generic "فشل إرسال الرسالة" for three days, and again to number 38 (64 threads).
    //
    // بدل ما نرمي الخطأ في وش المودريتور: ندوّر على الجلسة الحيّة لنفس الرقم
    // (بالليبل) ونبعت عليها. المحادثة بتفضل بمفتاحها القديم والرسالة بتوصل.
    //
    // نفس المعالجة لما الجلسة موجودة بس **مش WORKING** (الرقم خرج من واتساب →
    // SCAN_QR_CODE، أو FAILED): لو فيه جلسة حيّة تانية بنفس الليبل نبعت عليها،
    // وإلا نقول للمودريتور بالظبط إن الرقم نفسه هو اللي واقع وإيه اللي يتعمل —
    // «send failed» كان بيخلّي الرقم يفضل واقع ساعات ومحدش عارف.
    if (isSessionUnusableError(e)) {
      const live = await findLiveSessionForLabel(conv.channelNumberDisplay, session);
      if (live) {
        console.warn(`[waha-send] ${session} مش نافعة — إعادة المحاولة على ${live} (رقم ${gatewayLogRef(conversationId)})`);
        try {
          messageId = await sendCustomerWahaText({ collection: 'gateway_conversations', conversationId }, live, address, text, sendOptions);
          sentSession = live;
        } catch (e2) {
          if (e2 instanceof RecipientSuppressed) return NextResponse.json({ error: e2.message, code: e2.code }, { status: 409 });
          console.error('[waha-send] retry on live session failed', safeErrorDetail(e2));
          return NextResponse.json({ error: 'send failed' }, { status: 502 });
        }
      } else {
        console.error('[waha-send] send failed', safeErrorDetail(e));
        return NextResponse.json(
          { error: describeUnusableSession(conv.channelNumberDisplay, session, e), code: 'session_unusable' },
          { status: 409 },
        );
      }
    } else {
      console.error('[waha-send] send failed', safeErrorDetail(e));
      return NextResponse.json({ error: 'send failed' }, { status: 502 });
    }
  }

  try {
    await saveGatewayOutboundMessage({
      // الجلسة اللي الرسالة **اتبعتت** عليها فعلاً — عشان مفتاح منع التكرار يطابق
      // الصدى اللي هيرجع من WAHA بعدين. المحادثة نفسها بتتحدد بـconversationId.
      session: sentSession,
      brandId,
      channelNumberDisplay: conv.channelNumberDisplay ?? null,
      customerPhone: phone,
      customerLid: conv.clientLid ?? null,
      conversationId,
      text,
      quote,
      providerMessageId: messageId || '',
      sentBy: auth.uid, // authenticated uid only — never client-supplied (audit integrity)
      sentByName: auth.name,
    });
  } catch (e) {
    // The message WAS sent on WhatsApp; only the local mirror failed — report success, log the miss.
    console.error('[waha-send] outbound save failed (message already sent)', safeErrorDetail(e));
  }

  return NextResponse.json({ ok: true, messageId });
}
