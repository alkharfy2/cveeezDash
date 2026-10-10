import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { requireStaff } from '@/lib/api-auth';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const userId = formData.get('userId') as string | null;

    if (!file || !userId) {
      return NextResponse.json({ error: 'الملف ومعرف المستخدم مطلوبان' }, { status: 400 });
    }

    // Only upload your own profile photo (or admin uploading for anyone).
    if (op.uid !== userId && !can(op.access ?? op, 'settings.users')) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json({ error: 'نوع الملف غير مدعوم. الأنواع المسموحة: JPG, PNG, WEBP' }, { status: 400 });
    }

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: 'الملف كبير جداً. الحد الأقصى: 5 ميجابايت' }, { status: 400 });
    }

    const timestamp = Date.now();
    const ext = file.name.split('.').pop() || 'jpg';
    const filePath = `profile-photos/${userId}-${timestamp}.${ext}`;

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: filePath,
        Body: buffer,
        ContentType: file.type,
        CacheControl: 'public, max-age=86400',
      })
    );

    const publicUrl = `${R2_PUBLIC_URL}/${filePath}`;

    return NextResponse.json({ url: publicUrl });
  } catch (error) {
    console.error('Profile upload error:', error);
    return NextResponse.json({ error: 'فشل رفع الصورة' }, { status: 500 });
  }
}
