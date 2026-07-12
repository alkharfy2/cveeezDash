import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { sendWahaMedia } from '@/lib/gateway/waha-client';
import { saveGatewayOutboundMessage } from '@/lib/gateway/save';
import { normalizePhoneForConversationId } from '@/lib/gateway/normalize';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// POST /api/waha/send-media — moderator sends an outbound image/video/audio/document on a gateway
// conversation (multipart form: file, conversationId, idempotencyKey?, caption?). Same SECURITY anchor
// as /api/waha/send: session/destination/brand are derived from the EXISTING conversation doc, never
// from client input. The file is stored in R2, then WAHA delivers it from that url.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: 'bad form' }, { status: 400 });
  }
  const file = form.get('file');
  const conversationId = String(form.get('conversationId') || '');
  const caption = String(form.get('caption') || '').trim().slice(0, 1024) || undefined;
  const idempotencyKey = String(form.get('idempotencyKey') || '').trim();
  if (!(file instanceof File)) return NextResponse.json({ error: 'file required' }, { status: 400 });
  if (!conversationId) return NextResponse.json({ error: 'conversationId required' }, { status: 400 });
  if (file.size > 16 * 1024 * 1024) return NextResponse.json({ error: 'file too large (16MB max)' }, { status: 413 });

  // Idempotency (mirror /api/waha/send): a retry with the same key never double-sends.
  if (idempotencyKey) {
    try {
      await getAdminDb()
        .collection('gateway_send_locks')
        .doc(idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100) || 'x')
        .create({ conversationId, at: Timestamp.now() });
    } catch {
      return NextResponse.json({ ok: true, duplicate: true });
    }
  }

  // Authorization anchor: the conversation MUST already exist; derive everything from it.
  const convRef = getAdminDb().collection('gateway_conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists) return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
  const conv = convSnap.data() as {
    channelNumberId?: string; clientPhone?: string; brandId?: string; channelNumberDisplay?: string;
  };
  const session = String(conv.channelNumberId || '');
  const phone = normalizePhoneForConversationId(conv.clientPhone);
  if (!session || !phone) return NextResponse.json({ error: 'conversation missing session/phone' }, { status: 422 });
  const brandId = conv.brandId || 'unknown';

  const mime = file.type || 'application/octet-stream';
  const mediaType: 'image' | 'video' | 'audio' | 'document' =
    mime.startsWith('image/') ? 'image'
      : mime.startsWith('video/') ? 'video'
        : mime.startsWith('audio/') ? 'audio'
          : 'document';

  // Store in R2 first (also the url the chat panel renders for the outbound bubble).
  let url: string;
  try {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');
    const ext = (file.name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
    const key = `gateway-media/out-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: Buffer.from(await file.arrayBuffer()),
        ContentType: mime.split(';')[0].trim(),
        CacheControl: 'public, max-age=31536000',
      }),
    );
    url = `${R2_PUBLIC_URL}/${key}`;
  } catch (e) {
    console.error('[waha-send-media] R2 upload failed', e);
    return NextResponse.json({ error: 'upload failed' }, { status: 502 });
  }

  let messageId: string | null = null;
  try {
    messageId = await sendWahaMedia(session, phone, mediaType, url, file.name || `file.${mediaType}`, mime, caption);
  } catch (e) {
    console.error('[waha-send-media] send failed', e);
    return NextResponse.json({ error: 'send failed' }, { status: 502 });
  }

  try {
    await saveGatewayOutboundMessage({
      session,
      brandId,
      channelNumberDisplay: conv.channelNumberDisplay ?? null,
      customerPhone: phone,
      conversationId,
      text: '',
      providerMessageId: messageId || '',
      sentBy: auth.uid,
      sentByName: auth.name,
      mediaType,
      mediaUrl: url,
      caption,
      fileName: file.name || undefined,
      mimeType: mime,
    });
  } catch (e) {
    console.error('[waha-send-media] outbound save failed (message already sent)', e);
  }

  return NextResponse.json({ ok: true, messageId, mediaUrl: url });
}
