import { NextRequest, NextResponse } from 'next/server';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';

/**
 * الأنواع المدعومة للملفات
 */
const ALLOWED_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/heic',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

/**
 * الحد الأقصى لحجم الملف (15 ميجابايت)
 */
const MAX_FILE_SIZE = 15 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const taskId = formData.get('taskId') as string | null;
    const folder = formData.get('folder') as string | null;

    if (!file || !taskId || !folder) {
      return NextResponse.json(
        { error: 'الملف ومعرف المهمة والمجلد مطلوبون' },
        { status: 400 }
      );
    }

    // التحقق من النوع
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: 'نوع الملف غير مدعوم. الأنواع المسموحة: PNG, JPG, WEBP, HEIC, PDF, DOC, DOCX' },
        { status: 400 }
      );
    }

    // التحقق من الحجم
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: 'الملف كبير جداً. الحد الأقصى: 15 ميجابايت' },
        { status: 400 }
      );
    }

    // إنشاء اسم ملف آمن
    const timestamp = Date.now();
    const fileExtension = file.name.split('.').pop() || '';
    const safeFileName = `${timestamp}.${fileExtension}`;
    const filePath = `tasks/${taskId}/${folder}/${safeFileName}`;

    // تحويل الملف إلى Buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // رفع الملف إلى R2
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: filePath,
        Body: buffer,
        ContentType: file.type,
        CacheControl: 'public, max-age=3600',
      })
    );

    // بناء URL العام
    const publicUrl = `${R2_PUBLIC_URL}/${filePath}`;

    return NextResponse.json({
      url: publicUrl,
      fileName: file.name,
      error: null,
    });
  } catch (err) {
    console.error('Upload error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء رفع الملف' },
      { status: 500 }
    );
  }
}
