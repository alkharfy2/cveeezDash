import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from "@/lib/api-auth";
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';
import { fetchMetaWithRetry } from '@/lib/meta-retry';
import { isBsuid } from '@/lib/whatsapp/identity';

const getApiBase = () =>
  `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;
const getSalesPhoneNumberId = () => process.env.SALES_WHATSAPP_PHONE_NUMBER_ID!;
const getSalesAccessToken = () => process.env.SALES_WHATSAPP_ACCESS_TOKEN!;

// Upload media to WhatsApp (sales channel)
async function uploadSalesMedia(buffer: Buffer, mimeType: string, fileName: string): Promise<string> {
  const result = await fetchMetaWithRetry(() => {
    // FormData bodies can't be replayed across attempts — rebuild per request.
    const formData = new FormData();
    formData.append('messaging_product', 'whatsapp');
    formData.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), fileName);
    formData.append('type', mimeType);
    return fetch(`${getApiBase()}/${getSalesPhoneNumberId()}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getSalesAccessToken()}` },
      body: formData,
    });
  }, 'Sales WhatsApp media upload');

  if (!result.ok) {
    throw new Error(`فشل رفع الملف: ${result.errMsg}`);
  }
  return result.data.id;
}

// Send media by ID (sales channel)
async function sendSalesMediaById(
  to: string,
  mediaType: 'image' | 'document' | 'audio' | 'video',
  mediaId: string,
  opts?: { caption?: string; filename?: string }
): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mediaObj: Record<string, any> = { id: mediaId };
  if (opts?.caption) mediaObj.caption = opts.caption;
  if (opts?.filename && mediaType === 'document') mediaObj.filename = opts.filename;

  const result = await fetchMetaWithRetry(() =>
    fetch(`${getApiBase()}/${getSalesPhoneNumberId()}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${getSalesAccessToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        // BSUID (no phone) → `recipient`; see src/lib/whatsapp/identity.ts
        ...(isBsuid(to) ? { recipient: to } : { to }),
        type: mediaType,
        [mediaType]: mediaObj,
      }),
    }), 'Sales WhatsApp media send');

  if (!result.ok) {
    throw new Error(`فشل إرسال الملف: ${result.errMsg}`);
  }
  return result.data.messages?.[0]?.id || '';
}

// POST /api/whatsapp/upload-send-sales — Upload media & send via sales channel
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const to = formData.get('to') as string | null;
    const mediaType = formData.get('mediaType') as string | null;
    const caption = formData.get('caption') as string | null;
    // Identity comes from the verified token — never trust a client-supplied sentBy.
    const sentBy = op.uid;

    if (!file || !to || !mediaType) {
      return NextResponse.json(
        { error: 'الحقول المطلوبة: file, to, mediaType' },
        { status: 400 }
      );
    }

    const validTypes = ['image', 'document', 'audio', 'video'];
    if (!validTypes.includes(mediaType)) {
      return NextResponse.json(
        { error: `نوع الملف غير مدعوم: ${mediaType}` },
        { status: 400 }
      );
    }

    const suppressed = await suppressionResponse({ collection: 'sales_whatsapp_conversations', to });
    if (suppressed) return suppressed;
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Upload to WhatsApp
    const waMediaId = await uploadSalesMedia(buffer, file.type, file.name);

    // Send media message
    const finalSuppressed = await suppressionResponse({ collection: 'sales_whatsapp_conversations', to });
    if (finalSuppressed) return finalSuppressed;
    const waMessageId = await sendSalesMediaById(
      to,
      mediaType as 'image' | 'document' | 'audio' | 'video',
      waMediaId,
      { caption: caption || undefined, filename: file.name }
    );

    // Also upload to R2 for permanent storage
    let r2Url: string | undefined;
    try {
      const ext = file.name.split('.').pop() || 'bin';
      const filePath = `whatsapp-media/sales/${Date.now()}-${waMediaId}.${ext}`;
      await r2Client.send(
        new PutObjectCommand({
          Bucket: R2_BUCKET,
          Key: filePath,
          Body: buffer,
          ContentType: file.type,
          CacheControl: 'public, max-age=31536000',
        })
      );
      r2Url = `${R2_PUBLIC_URL}/${filePath}`;
    } catch (r2Err) {
      console.error('Failed to upload to R2 (sales):', r2Err);
    }

    // Save outbound message
    await saveOutboundMessage({
      to,
      type: mediaType as 'image' | 'document' | 'audio' | 'video',
      content: {
        mediaId: waMediaId,
        ...(r2Url && { mediaUrl: r2Url }),
        mimeType: file.type,
        fileName: file.name,
        ...(caption && { caption }),
      },
      waMessageId,
      sentBy,
      line: 'promptmaster',
    });

    return NextResponse.json({ success: true, messageId: waMessageId });
  } catch (error) {
    console.error('Upload & send error (sales):', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
