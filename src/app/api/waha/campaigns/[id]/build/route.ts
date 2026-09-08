import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { logActivityAdmin } from '@/lib/activity-logger-admin';
import { buildRecipients } from '@/lib/gateway/campaign-store';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // 4 أرقام × قوايم شاتات + كتابة مئات المستندات — القياس الفعلي عدّى الـ60

/**
 * POST /api/waha/campaigns/[id]/build — بيحوّل الفلاتر لمستلمين فعليين.
 *
 * ⚠️ الخطوة دي **بتكتب** لكن **مش بتبعت**. الحملة بتبقى `ready` وبتستنى ضغطة
 * «شغّل» منفصلة. الفصل ده مقصود: بناء 600 مستلم فعل هادي قابل للمراجعة، وتشغيل
 * الحملة فعل مالوش رجعة على أرقام عملاء حقيقيين.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  // البناء بيمسح ويعيد كتابة مئات المستندات — ضغطة متكررة تكلّف كتير
  const rl = rateLimit(`waha-campaign-build:${auth.uid}`, { maxRequests: 5, windowMs: 60_000 });
  if (rl) return rl;

  const { id } = await ctx.params;
  try {
    const result = await buildRecipients(id);
    await logActivityAdmin({
      type: 'bulk_action',
      title: 'بناء مستلمي حملة بوابة',
      description: `الحملة ${id}: ${result.total} مستلم على الأرقام ${result.sessions.join('، ')}`,
      userId: auth.uid,
      userName: auth.name,
      userRole: auth.role,
      entityId: id,
    }).catch(() => { /* التسجيل مايوقفش البناء */ });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'فشل بناء المستلمين';
    console.error('[campaigns] build failed', e);
    // رسايل التحقق (حالة غلط / حملة مش موجودة) لازم توصل للأدمن زي ما هي؛
    // أي حاجة تانية بتبقى 503 عشان الواجهة تعرف تفرق بين «غلط منك» و«جرّب تاني».
    const isValidation = msg.includes('مش ممكن') || msg.includes('not found');
    return NextResponse.json({ error: msg }, { status: isValidation ? 409 : 503 });
  }
}
