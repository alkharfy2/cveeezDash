import { safeErrorDetail } from '@/lib/sanad/redact';
import { RecipientSuppressed } from '@/lib/gateway/suppression';
import { protectedConversation } from '@/lib/gateway/privacy';
import { storeHandoffBytes } from '@/lib/gateway/handoff-media';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { canSeeConversation } from '@/lib/whatsapp/ownership';
import { canAccessConversationBrand, conversationBrand } from '@/lib/whatsapp/brand-access';
import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { brandFeatureGuard } from '@/lib/brands/feature-guard';
import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { sendCustomerWahaMedia } from '@/lib/gateway/customer-send';
import { saveGatewayOutboundMessage } from '@/lib/gateway/save';
import { normalizePhoneForConversationId, gatewaySendAddress } from '@/lib/gateway/normalize';
import { findLiveSessionForLabel, isSessionUnusableError, describeUnusableSession, describeMediaSendFailure } from '@/lib/gateway/session-heal';
import { isAlreadyExistsError, toOperatorErrorMessage } from '@/lib/firestore-errors';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// POST /api/waha/send-media — moderator sends outbound media on a gateway conversation. Two inputs:
//   • multipart form (file, conversationId, idempotencyKey?, caption?)  → uploads to R2 then sends
//   • application/json ({conversationId, mediaUrl, mimeType, fileName, caption?, idempotencyKey?})
//     → sends an EXISTING R2 item (media library) without re-uploading. mediaUrl MUST be our R2 url.
// Same SECURITY anchor as /api/waha/send: session/destination/brand come from the conversation doc.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request, { checkRevoked: true });
  if (auth instanceof NextResponse) return auth;
  if (!can(auth.access ?? auth, 'inbox.view')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const ct = request.headers.get('content-type') || '';
  let conversationId = '';
  let idempotencyKey = '';
  let caption: string | undefined;
  let mime = 'application/octet-stream';
  let fileName = '';
  let existingUrl: string | null = null; // library (json) path
  let fileBuffer: Buffer | null = null; // upload (multipart) path

  if (ct.includes('application/json')) {
    let body: { conversationId?: string; mediaUrl?: string; mimeType?: string; fileName?: string; caption?: string; idempotencyKey?: string };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'bad json' }, { status: 400 });
    }
    conversationId = String(body.conversationId || '');
    idempotencyKey = String(body.idempotencyKey || '').trim();
    caption = String(body.caption || '').trim().slice(0, 1024) || undefined;
    mime = String(body.mimeType || 'application/octet-stream');
    fileName = String(body.fileName || '');
    existingUrl = String(body.mediaUrl || '');
    // SSRF guard: only our own R2 objects may be sent by url (WAHA fetches it).
    const { R2_PUBLIC_URL } = await import('@/lib/r2');
    if (!R2_PUBLIC_URL || !existingUrl.startsWith(`${R2_PUBLIC_URL}/`)) {
      return NextResponse.json({ error: 'invalid mediaUrl' }, { status: 400 });
    }
  } else {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: 'bad form' }, { status: 400 });
    }
    const file = form.get('file');
    conversationId = String(form.get('conversationId') || '');
    caption = String(form.get('caption') || '').trim().slice(0, 1024) || undefined;
    idempotencyKey = String(form.get('idempotencyKey') || '').trim();
    if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 });
    if (file.size > 16 * 1024 * 1024) return NextResponse.json({ error: 'file too large (16MB max)' }, { status: 413 });
    mime = file.type || 'application/octet-stream';
    fileName = file.name || '';
    fileBuffer = Buffer.from(await file.arrayBuffer());
  }

  if (!conversationId) return NextResponse.json({ error: 'conversationId required' }, { status: 400 });

  // SERVER-SIDE ban-safety throttle (Phase-5 review): the client cap+pacing lives per React instance,
  // so two tabs / two moderators could burst the unofficial number. Enforce a minimum gap between media
  // sends to the SAME conversation here (the trust boundary) — a too-fast send is rejected, not delayed.
  const MIN_MEDIA_GAP_MS = 1500;
  const throttleRef = getAdminDb().collection('gateway_media_throttle').doc(conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 200) || 'x');
  try {
    const tooSoon = await getAdminDb().runTransaction(async (tx) => {
      const s = await tx.get(throttleRef);
      const last = s.exists ? ((s.data()?.lastAt as Timestamp | undefined)?.toMillis?.() || 0) : 0;
      if (Date.now() - last < MIN_MEDIA_GAP_MS) return true;
      tx.set(throttleRef, { lastAt: Timestamp.now() }, { merge: true });
      return false;
    });
    if (tooSoon) return NextResponse.json({ error: 'throttled', retry: true }, { status: 429 });
  } catch (e) {
    console.error('[waha-send-media] throttle check failed', safeErrorDetail(e)); // fail-open: don't block sends on a throttle error
  }

  // Authorization anchor: the conversation MUST already exist; derive everything from it.
  const convRef = getAdminDb().collection('gateway_conversations').doc(conversationId);
  let convSnap;
  try {
    convSnap = await convRef.get();
  } catch (e) {
    console.error('[waha-send-media] conversation lookup failed', safeErrorDetail(e));
    return NextResponse.json(
      { error: toOperatorErrorMessage(e, 'تعذّر قراءة المحادثة — حاول تاني') },
      { status: 503 },
    );
  }
  if (!convSnap.exists) return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
  const conv = convSnap.data() as {
    channelNumberId?: string; clientPhone?: string | null; clientLid?: string | null;
    brandId?: string; channelNumberDisplay?: string;
  };
  if (!canSeeConversation({ ...convSnap.data(), channel: 'gateway' }, auth)
    || !canAccessConversationBrand({ ...auth.access, uid: auth.uid, role: auth.role }, conversationBrand('gateway', conv.brandId), convSnap.data()!)) {
    return NextResponse.json({ error: 'مش مسموح لك ترد على المحادثة دي' }, { status: 403 });
  }
  const suppressed = await suppressionResponse({ collection: 'gateway_conversations', conversationId });
  if (suppressed) return suppressed;
  const session = String(conv.channelNumberId || '');
  // نفس قاعدة مسار النص: الرقم لو موجود، وإلا عنوان الـlid.
  const address = gatewaySendAddress(conv);
  const phone = normalizePhoneForConversationId(conv.clientPhone);
  if (!session || !address) return NextResponse.json({ error: 'conversation missing session/phone' }, { status: 422 });
  const brandId = conv.brandId || 'unknown';
  if (existingUrl) { const denied = await brandFeatureGuard(brandId, 'mediaLibrary', 'gateway', auth, { data: convSnap.data() }); if (denied) return denied; }

  // Idempotency (mirror /api/waha/send): a retry with the same key never double-sends.
  // ONLY ALREADY_EXISTS counts as success — a bare catch here reported ok:true for every Firestore
  // failure, so during the quota outage the file was never sent yet the inbox showed it delivered.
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
      console.error('[waha-send-media] idempotency lock failed — refusing to send', safeErrorDetail(e));
      return NextResponse.json(
        { error: toOperatorErrorMessage(e, 'تعذّر تأمين الإرسال — حاول تاني') },
        { status: 503 },
      );
    }
  }

  const mediaType: 'image' | 'video' | 'audio' | 'document' =
    mime.startsWith('image/') ? 'image'
      : mime.startsWith('video/') ? 'video'
        : mime.startsWith('audio/') ? 'audio'
          : 'document';

  // Resolve the url WAHA will deliver: the existing library url, or a fresh R2 upload of the file.
  let url = '';
  let privateFileId: string | undefined;
  let privateData: string | undefined;
  if (fileBuffer && protectedConversation(convSnap.data())) {
    try {
      privateFileId = await storeHandoffBytes({ db: getAdminDb(), store: privateR2Store() }, conversationId, fileBuffer, mime);
      privateData = fileBuffer.toString('base64');
    } catch { return NextResponse.json({ error: 'تعذّر حفظ الملف الخاص — حاول تاني' }, { status: 422 }); }
  } else if (existingUrl) {
    url = existingUrl;
  } else {
    try {
      const { PutObjectCommand } = await import('@aws-sdk/client-s3');
      const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');
      const ext = (fileName.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
      const key = `gateway-media/out-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      await r2Client.send(
        new PutObjectCommand({
          Bucket: R2_BUCKET,
          Key: key,
          Body: fileBuffer as Buffer,
          ContentType: mime.split(';')[0].trim(),
          CacheControl: 'public, max-age=31536000',
        }),
      );
      url = `${R2_PUBLIC_URL}/${key}`;
    } catch (e) {
      console.error('[waha-send-media] R2 upload failed', safeErrorDetail(e));
      return NextResponse.json({ error: 'upload failed' }, { status: 502 });
    }
  }

  let messageId: string | null = null;
  let sentSession = session;
  try {
    messageId = await sendCustomerWahaMedia({ collection: 'gateway_conversations', conversationId }, session, address, mediaType, url, fileName || `file.${mediaType}`, mime, caption, privateData);
  } catch (e) {
    if (e instanceof RecipientSuppressed) return NextResponse.json({ error: e.message, code: e.code }, { status: 409 });
    // نفس معالجة الجلسة المتغيّر اسمها اللي في مسار النص — لازم الاتنين يتصرفوا
    // نفس التصرف، وإلا الرد بالنص يشتغل والملف يفشل على نفس المحادثة بالظبط.
    const unusable = isSessionUnusableError(e);
    const live = unusable ? await findLiveSessionForLabel(conv.channelNumberDisplay, session) : null;
    if (!live) {
      console.error('[waha-send-media] send failed', safeErrorDetail(e));
      // الرقم نفسه خرج/واقع: قول ده بالاسم بدل «send failed» — زي مسار النص بالظبط.
      if (unusable) {
        return NextResponse.json(
          { error: describeUnusableSession(conv.channelNumberDisplay, session, e), code: 'session_unusable' },
          { status: 409 },
        );
      }
      return NextResponse.json({ error: describeMediaSendFailure(conv.channelNumberDisplay, session, e) }, { status: 502 });
    }
    console.warn(`[waha-send-media] ${session} مش نافعة — إعادة المحاولة على ${live}`);
    try {
      messageId = await sendCustomerWahaMedia({ collection: 'gateway_conversations', conversationId }, live, address, mediaType, url, fileName || `file.${mediaType}`, mime, caption, privateData);
      sentSession = live;
    } catch (e2) {
      if (e2 instanceof RecipientSuppressed) return NextResponse.json({ error: e2.message, code: e2.code }, { status: 409 });
      console.error('[waha-send-media] retry on live session failed', safeErrorDetail(e2));
      return NextResponse.json({ error: describeMediaSendFailure(conv.channelNumberDisplay, live, e2) }, { status: 502 });
    }
  }

  try {
    await saveGatewayOutboundMessage({
      session: sentSession,
      brandId,
      channelNumberDisplay: conv.channelNumberDisplay ?? null,
      customerPhone: phone,
      customerLid: conv.clientLid ?? null,
      conversationId,
      text: '',
      providerMessageId: messageId || '',
      sentBy: auth.uid,
      sentByName: auth.name,
      mediaType,
      mediaUrl: url || undefined,
      ...(privateFileId ? { sanadFileId: privateFileId, sanadHandoffMedia: true } : {}),
      caption,
      fileName: fileName || undefined,
      mimeType: mime,
    });
  } catch (e) {
    console.error('[waha-send-media] outbound save failed (message already sent)', safeErrorDetail(e));
  }

  return NextResponse.json({ ok: true, messageId, mediaUrl: url });
}
