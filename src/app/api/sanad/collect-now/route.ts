import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const maxDuration = 480;

/**
 * Sanad Phase B — the admin's manual «شغّل التجميع دلوقتي» button (owner request, 2026-11-21).
 * Same run as the daily cron, minus the working-day gate. Admin only. The enable flags, the JSearch monthly
 * cap, the provider's own quota and the per-day search cache still apply, so a second press on the same
 * Cairo day costs no JSearch request. Public job data only; it sends nothing to anyone.
 * `?source=apify` runs the separate owner-enabled Apify collector with its own paid cap and deadline.
 * `?source=tanqeeb` runs the separately enabled free HTML collector (`tanqeeb_more`: the newer tracks' pages).
 */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const source = request.nextUrl.searchParams.get('source');
  if (source && !['telegram_ocr', 'tanqeeb', 'tanqeeb_more', 'apify'].includes(source))
    return NextResponse.json({ error: 'unsupported_source' }, { status: 400 });
  try {
    if (request.nextUrl.searchParams.get('source') === 'telegram_ocr') {
      const { runSanadTelegramOcr } = await import('@/lib/sanad/jobs/run-telegram-ocr');
      return NextResponse.json(await runSanadTelegramOcr({ manual: true }));
    }
    if (source === 'tanqeeb' || source === 'tanqeeb_more') {
      const { runSanadTanqeeb } = await import('@/lib/sanad/jobs/run-tanqeeb');
      return NextResponse.json(await runSanadTanqeeb({ manual: true, wave: source === 'tanqeeb_more' ? 'more' : 'core' }));
    }
    if (request.nextUrl.searchParams.get('source') === 'apify') {
      const { runSanadApify } = await import('@/lib/sanad/jobs/run-apify');
      return NextResponse.json(await runSanadApify({ manual: true }));
    }
    const { runSanadCollection } = await import('@/lib/sanad/jobs/run');
    return NextResponse.json(await runSanadCollection({ manual: true }));
  } catch (e) {
    sanadLog.error('collect-now', 'failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
