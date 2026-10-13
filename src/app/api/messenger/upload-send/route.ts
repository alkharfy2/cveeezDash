import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';
import { sendMessengerAttachmentSmart, friendlyMessengerError, type MessengerAttachmentType } from '@/lib/messenger-api';
import { isSendpulseConfigured, resolveSpContactId, sendSpImage, sendSpFile } from '@/lib/messenger/sendpulse';
import { saveOutboundMessengerMessage } from '@/lib/messenger/save-message';
import { pageForConversation } from '@/lib/messenger/pages';
import { getDb } from '@/lib/whatsapp/db';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import type { WhatsAppMessageType } from '@/lib/types';

const PSID_REGEX = /^\d{6,25}$/;

// mediaType (chat-panel form field) → Messenger attachment type + our enum.
const ATTACHMENT_MAP: Record<string, { att: MessengerAttachmentType; type: WhatsAppMessageType }> = {
  image: { att: 'image', type: 'image' },
  video: { att: 'video', type: 'video' },
  audio: { att: 'audio', type: 'audio' },
  document: { att: 'file', type: 'document' },
};

// POST /api/messenger/upload-send — upload a file to R2 then send it via Messenger
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const limited = rateLimit(`messenger-upload:${op.uid}`, { maxRequests: 20, windowMs: 60_000 });
    if (limited) return limited;

    const form = await request.formData();
    const file = form.get('file');
    const to = String(form.get('to') || '');
    const mediaType = String(form.get('mediaType') || 'document');

    if (!(file instanceof File) || !to) {
      return NextResponse.json({ error: 'file و to مطلوبان' }, { status: 400 });
    }
    if (!PSID_REGEX.test(to)) {
      return NextResponse.json({ error: 'معرّف المستلم (PSID) غير صالح' }, { status: 400 });
    }

    // Send from the conversation's own page (a PSID is page-scoped).
    const convSnap = await getDb().collection('messenger_conversations').doc(to).get();
    const page = await pageForConversation(convSnap.data());
    if (!page) {
      return NextResponse.json({ error: 'صفحة المحادثة دي مش مربوطة بالداشبورد' }, { status: 409 });
    }

    const mapping = ATTACHMENT_MAP[mediaType] || ATTACHMENT_MAP.document;

    const buffer = Buffer.from(await file.arrayBuffer());
    const ext = (file.name.split('.').pop() || 'bin').toLowerCase();
    const key = `messenger-media/${Date.now()}-${crypto.randomUUID()}.${ext}`;

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        Body: buffer,
        ContentType: file.type || 'application/octet-stream',
        CacheControl: 'public, max-age=31536000',
      })
    );

    const publicUrl = `${R2_PUBLIC_URL}/${key}`;

    // Prefer the SendPulse bridge (works for real customers pre-review) when the page has a bot there.
    let messageId: string;
    const spContactId = isSendpulseConfigured() ? await resolveSpContactId(to, page.pageId).catch(() => null) : null;
    if (spContactId) {
      if (mapping.att === 'image') await sendSpImage(spContactId, publicUrl, to);
      else await sendSpFile(spContactId, publicUrl, to);
      messageId = `sp_out_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    } else {
      messageId = await sendMessengerAttachmentSmart(to, publicUrl, mapping.att, page.pageId);
    }

    await saveOutboundMessengerMessage({
      to,
      type: mapping.type,
      content: { mediaUrl: publicUrl, fileName: file.name, mimeType: file.type },
      messageId,
      sentBy: op.uid,
      pageId: page.pageId,
      brandId: page.brandId,
    });

    return NextResponse.json({ success: true, messageId, url: publicUrl });
  } catch (error) {
    console.error('Messenger upload-send error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    const friendly = friendlyMessengerError(message);
    if (friendly) {
      return NextResponse.json({ error: friendly.error, code: friendly.code }, { status: friendly.status });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
