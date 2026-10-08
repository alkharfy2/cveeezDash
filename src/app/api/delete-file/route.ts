import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { requireStaff } from '@/lib/api-auth';
import { recordAudit } from '@/lib/audit/audit-log';

/**
 * «حذف» ملف من مهمة — الملف نفسه **مابيتمسحش** (قاعدة المالك، أكتوبر 2026).
 *
 * كان أي موظف (حتى المصمم) يقدر يمسح ملف أي مهمة من R2 بالرابط، أو كل ملفات مهمة مرة واحدة،
 * ومفيش رجوع. دلوقتي الشاشة بتشيل رابط الملف من المهمة زي ما هي (ده اللي المستخدم عايزه)،
 * والملف بيفضل في التخزين ويتسجل مين شاله وإمتى — فلو اتشال غلط يرجع.
 * الشكل والرد زي الأول عشان الشاشات الموجودة تفضل شغالة.
 */
export async function POST(request: NextRequest) {
  const limited = rateLimit(getClientIp(request), { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;

  try {
    const body = await request.json();
    const { fileUrl, taskId } = body as { fileUrl?: string; taskId?: string };
    if (!fileUrl && !taskId) {
      return NextResponse.json({ error: 'fileUrl or taskId is required' }, { status: 400 });
    }

    await recordAudit({
      action: fileUrl ? 'file.unlink' : 'task_files.unlink',
      actorUid: op.uid,
      actorName: op.name,
      target: { collection: 'tasks', id: String(taskId || '') || 'unknown' },
      after: { fileUrl: fileUrl ?? null, keptInStorage: true },
    });

    return NextResponse.json({ success: true, kept: true });
  } catch (err) {
    console.error('Delete-file (unlink) error:', err);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
