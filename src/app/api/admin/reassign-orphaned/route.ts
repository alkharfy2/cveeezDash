/**
 * إعادة توزيع محادثات الموظفين اللي مبقوش شغالين — الواجهة الإدارية.
 * كل المنطق في `src/lib/whatsapp/reassign-orphaned.ts` عشان مسار التعطيل ينده
 * نفس الكود بالحرف بدل نسخة تانية.
 *
 * GET             — تجربة (عدّ وتقرير، مفيش أي كتابة)
 * POST ?dry=0     — التنفيذ الفعلي
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireOperatorOrSecret } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { reassignOrphanedConversations } from '@/lib/whatsapp/reassign-orphaned';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  return run(req, true);
}

export async function POST(req: NextRequest) {
  return run(req, req.nextUrl.searchParams.get('dry') !== '0');
}

async function run(req: NextRequest, dry: boolean) {
  // بيقبل سر السيرفر كمان (زي باقي المهام الإدارية اللي بتتشغّل من كرون): العملية
  // دي بتتنفّذ لحظة تعطيل موظف ومن التشغيل اليدوي، والاتنين محتاجين نفس المسار.
  // `requireOperatorOrSecret` بترجّع دور admin للسر، فالحارس تحت بيعدّي.
  const op = await requireOperatorOrSecret(req);
  if (op instanceof NextResponse) return op;
  // Secret actors have no user access document; retain their existing authorization.
  if (op.access && !can(op.access, 'settings.users')) {
    return NextResponse.json({ error: 'إعادة التوزيع للأدمن فقط' }, { status: 403 });
  }

  try {
    const onlyOwner = req.nextUrl.searchParams.get('owner') || undefined;
    const includeUnowned = req.nextUrl.searchParams.get('unowned') !== '0';
    // `?unownedOnly=1` = وزّع اللي **مالوش صاحب خالص** بس، وسيب أرشيف الخارجين.
    // الفرق مش تفصيلة: 1,019 مقابل 6,184 محادثة على الإنتاج (6 سبتمبر 2026).
    const onlyUnowned = req.nextUrl.searchParams.get('unownedOnly') === '1';
    const result = await reassignOrphanedConversations({
      dryRun: dry, onlyOwner, includeUnowned, onlyUnowned, db: getAdminDb(),
    });
    return NextResponse.json({
      ok: true,
      ...result,
      note: dry
        ? 'تجربة بس — مفيش أي كتابة حصلت. ابعت POST بـ?dry=0 للتنفيذ.'
        : 'اتنفّذ. كل محادثة عليها transferredFrom + transferReason.',
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error('[reassign-orphaned] error:', error);
    return NextResponse.json({ error }, { status: 500 });
  }
}
