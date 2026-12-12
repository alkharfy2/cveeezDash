import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { runCampaignTick } from '@/lib/gateway/campaign-engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // إرسال واحد + تسجيله؛ الإرسال نفسه فيه تأخير بشري

/**
 * نبضة حملات البوابة — **رسالة واحدة لكل نداء**.
 *
 * بتتجدول كل 5 دقايق في `vercel.json`. الإيقاع الحقيقي (10–20 دقيقة) بيتحكم فيه
 * المحرّك نفسه عن طريق `gateway_campaign_pacer`، مش عن طريق تردد الكرون — فلو
 * الكرون اتنده أكتر من اللازم، الرسايل **مش** بتتسرّع.
 *
 * الكرون ده آمن للنداء المتكرر: كل الحجوزات (الفجوة، المستلم، خانة الرقم) ذرّية.
 */
export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const authHeader = request.headers.get('authorization')?.trim();
  if (!isCronAuthorized(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const result = await runCampaignTick();
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    // خطأ غير متوقع مايوقفش الجدولة — بنرجّع 500 عشان يبان في اللوج والنبضة
    // الجاية تحاول تاني.
    console.error('[cron/gateway-campaign-tick] failed', e);
    return NextResponse.json({ error: 'tick failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
