import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Hourly: the AI classifies customers nobody classified within the brand's hours (ai-stage-decide.ts); `?catchup=1` (daily)
 * looks back 7 days for threads an AI outage or the hourly budget left undecided. Changes stages
 * and sends Meta events, so it fails CLOSED without CRON_SECRET. Kill-switch: AI_STAGE_DECIDE_DISABLED=true.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (process.env.AI_STAGE_DECIDE_DISABLED === 'true') return NextResponse.json({ ok: true, skipped: 'disabled' });
  try {
    const db = getAdminDb();
    const [{ runAiStageDecisions }, { classifyClient }, { sendBrandQualifiedLead }] = await Promise.all([
      import('@/lib/whatsapp/ai-stage-decide'), import('@/ai/flows/classify-client'), import('@/lib/brands/meta-events'),
    ]);
    const catchUp = request.nextUrl.searchParams.get('catchup') === '1';
    const result = await runAiStageDecisions({
      db, now: Date.now(),
      classify: (conversationHistory, clientName, messageCount) => classifyClient({ conversationHistory, clientName, messageCount }),
      sendLead: (brandId, conversation) => brandId ? sendBrandQualifiedLead(db, brandId, conversation) : Promise.resolve(false),
    }, { catchUp });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error('[cron/ai-stage-decide] failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
