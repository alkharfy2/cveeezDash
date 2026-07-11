import { NextRequest, NextResponse } from 'next/server';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { requireOperator } from '@/lib/api-auth';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/jpg'];
const MAX_FILE_SIZE = 4 * 1024 * 1024; // 4MB — safely under Vercel's ~4.5MB body limit so our JSON error fires before the platform 413

export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'الملف مطلوب' }, { status: 400 });
    }

    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json({ error: 'نوع الملف غير مدعوم. الأنواع المسموحة: JPG, PNG' }, { status: 400 });
    }

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: 'الملف كبير جداً. الحد الأقصى: 4 ميجابايت' }, { status: 400 });
    }

    const timestamp = Date.now();
    const ext = file.name.split('.').pop() || 'jpg';
    const filePath = `broadcast-media/header-${timestamp}.${ext}`;

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Fail loud: never return a relative URL. If R2_PUBLIC_URL is missing/empty/non-absolute,
    // the downstream send path would hand Meta a link it cannot fetch → async 131053 failures.
    if (!R2_PUBLIC_URL || !R2_PUBLIC_URL.startsWith('http')) {
      console.error('[upload-header] NEXT_PUBLIC_R2_PUBLIC_URL not configured or not absolute');
      return NextResponse.json(
        { error: 'R2 public URL not configured — cannot produce a public media URL' },
        { status: 500 }
      );
    }

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: filePath,
        Body: buffer,
        ContentType: file.type,
        CacheControl: 'public, max-age=31536000',
      })
    );

    const publicUrl = `${R2_PUBLIC_URL}/${filePath}`;

    return NextResponse.json({ url: publicUrl });
  } catch (error) {
    console.error('Broadcast header upload error:', error);
    return NextResponse.json({ error: 'فشل رفع الصورة' }, { status: 500 });
  }
}
