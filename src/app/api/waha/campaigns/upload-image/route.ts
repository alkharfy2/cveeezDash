import { NextRequest, NextResponse } from 'next/server';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';

export const dynamic = 'force-dynamic';

/** حد واتساب للصور 5 ميجا — أكبر من كده WAHA بيفشل وقت الإرسال مش وقت الرفع. */
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * JPG و PNG بس. ⚠️ **webp لأ عن قصد**: واتساب بيعرض webp على إنه «ستيكر» مش
 * صورة، فعرض كامل كان هيوصل للعميل ستيكر من غير كابشن.
 */
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png' };

/**
 * POST /api/waha/campaigns/upload-image — صورة لعرض في حملة بوابة. **أدمن بس**.
 *
 * راوت منفصل عن `media-library/upload` لأن ده مش عنصر في مكتبة المودريتورز:
 * صورة الحملة مالهاش اسم ولا براند ولا فولدر، ومايصحش تظهر في مكتبة الشات.
 * الرابط الراجع بيتحفظ على العرض، و`isCampaignImageUrl` بيقبل روابط R2 دي بس.
 */
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  const rl = rateLimit(`waha-campaign-image:${auth.uid}`, { maxRequests: 20, windowMs: 60_000 });
  if (rl) return rl;

  if (!R2_PUBLIC_URL) {
    return NextResponse.json({ error: 'التخزين (R2) مش متظبط على السيرفر' }, { status: 503 });
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    file = form.get('file') as File | null;
  } catch {
    return NextResponse.json({ error: 'ملف مش صالح' }, { status: 400 });
  }
  if (!file) return NextResponse.json({ error: 'الملف مطلوب' }, { status: 400 });

  const ext = TYPES[file.type];
  if (!ext) return NextResponse.json({ error: 'الصورة لازم تبقى JPG أو PNG' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'الصورة أكبر من 5 ميجا' }, { status: 413 });

  const key = `gateway-campaigns/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  try {
    await r2Client.send(new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: Buffer.from(await file.arrayBuffer()),
      ContentType: file.type === 'image/jpg' ? 'image/jpeg' : file.type,
      CacheControl: 'public, max-age=31536000',
    }));
  } catch (e) {
    console.error('[campaign-image] upload failed', e);
    return NextResponse.json({ error: 'فشل الرفع — جرّب تاني' }, { status: 502 });
  }

  return NextResponse.json({ ok: true, url: `${R2_PUBLIC_URL}/${key}` });
}
