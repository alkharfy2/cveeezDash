import { NextRequest, NextResponse } from 'next/server';
import { DeleteObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { requireStaff } from '@/lib/api-auth';
import { r2Client, R2_BUCKET, R2_PUBLIC_URL } from '@/lib/r2';

/**
 * حذف ملف واحد أو جميع ملفات مهمة
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  try {
    const body = await request.json();
    const { fileUrl, taskId } = body;

    // حذف جميع ملفات مهمة
    if (taskId && !fileUrl) {
      const prefix = `tasks/${taskId}/`;

      // الحصول على قائمة الملفات في مجلد المهمة
      const listResult = await r2Client.send(
        new ListObjectsV2Command({
          Bucket: R2_BUCKET,
          Prefix: prefix,
        })
      );

      if (listResult.Contents && listResult.Contents.length > 0) {
        // حذف جميع الملفات
        await r2Client.send(
          new DeleteObjectsCommand({
            Bucket: R2_BUCKET,
            Delete: {
              Objects: listResult.Contents.map((obj) => ({ Key: obj.Key })),
            },
          })
        );
      }

      return NextResponse.json({ success: true });
    }

    // حذف ملف واحد
    if (fileUrl) {
      // استخراج المسار من URL العام
      const publicUrlBase = R2_PUBLIC_URL;
      let filePath: string;

      if (fileUrl.startsWith(publicUrlBase)) {
        filePath = fileUrl.replace(`${publicUrlBase}/`, '');
      } else {
        // محاولة استخراج المسار من URL Supabase القديم (backward compatibility)
        const pathMatch = fileUrl.match(/\/storage\/v1\/object\/public\/[^/]+\/(.+)/);
        if (pathMatch) {
          filePath = pathMatch[1];
        } else {
          // محاولة أخيرة: استخراج من أي URL يحتوي على tasks/
          const tasksMatch = fileUrl.match(/(tasks\/.+)/);
          if (tasksMatch) {
            filePath = tasksMatch[1];
          } else {
            return NextResponse.json(
              { error: 'Invalid file URL' },
              { status: 400 }
            );
          }
        }
      }

      await r2Client.send(
        new DeleteObjectCommand({
          Bucket: R2_BUCKET,
          Key: filePath,
        })
      );

      return NextResponse.json({ success: true });
    }

    return NextResponse.json(
      { error: 'fileUrl or taskId is required' },
      { status: 400 }
    );
  } catch (err) {
    console.error('Delete error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء حذف الملف' },
      { status: 500 }
    );
  }
}
