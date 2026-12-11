import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { uploadMedia, sendMediaByIdMessage } from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';

// POST /api/whatsapp/upload-send — Upload media to WhatsApp and send it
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

    const suppressed = await suppressionResponse({ to });
    if (suppressed) return suppressed;
    // Convert File to Buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Upload to WhatsApp
    const waMediaId = await uploadMedia(buffer, file.type, file.name);

    const finalSuppressed = await suppressionResponse({ to });
    if (finalSuppressed) return finalSuppressed;
    // Send the media message
    const waMessageId = await sendMediaByIdMessage(
      to,
      mediaType as 'image' | 'document' | 'audio' | 'video',
      waMediaId,
      { caption: caption || undefined, filename: file.name }
    );

    // Also upload to R2 for permanent storage / display in chat
    let r2Url: string | undefined;
    try {
      const ext = file.name.split('.').pop() || 'bin';
      const filePath = `whatsapp-media/${Date.now()}-${waMediaId}.${ext}`;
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
      console.error('Failed to upload to R2:', r2Err);
    }

    // Save outbound message to Firestore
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
    });

    return NextResponse.json({ success: true, messageId: waMessageId });
  } catch (error) {
    console.error('Upload & send error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
