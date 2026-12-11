import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';

/** Sanad Phase B supply report (B9) — admin only. Public job data; no customer data exists in Phase B. */
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const { buildSupplyReport } = await import('@/lib/sanad/jobs/report');
    const db = getAdminDb();
    const now = Date.now();
    const report = await buildSupplyReport(db, now);
    const { readApifySupplyStatus } = await import('@/lib/sanad/jobs/run-apify');
    const { readTanqeebSupplyStatus } = await import('@/lib/sanad/jobs/run-tanqeeb');
    const { readBoardsSupplyStatus } = await import('@/lib/sanad/jobs/run-boards');
    const { readTelegramOcrSupplyStatus } = await import('@/lib/sanad/jobs/run-telegram-ocr');
    const [apify, tanqeeb, boards, telegramOcr] = await Promise.all([
      readApifySupplyStatus(db, now), readTanqeebSupplyStatus(db), readBoardsSupplyStatus(db), readTelegramOcrSupplyStatus(db),
    ]);
    // A small sample of today's freshest postings for the demo screen (public fields only).
    const sample = await db.collection('sanad_postings').orderBy('lastSeenMs', 'desc').limit(40).get();
    const postings = sample.docs.filter(d => d.data().synthetic !== true).map((d) => {
      const p = d.data();
      return {
        id: d.id, source: p.source ?? null, title: p.title, employerName: p.employerName ?? null, roleId: p.roleId ?? null, governorate: p.governorate ?? null,
        metro: p.metro ?? null, seniority: p.seniority ?? null, publisher: p.publisher ?? null, ageLabel: p.ageLabel ?? null,
        disposition: p.disposition, reasons: p.reasons ?? [], applyUrl: p.applyUrl ?? null, vacancyId: p.vacancyId ?? null,
      };
    });
    return NextResponse.json({ ok: true, report, postings, apify, tanqeeb, boards, telegramOcr });
  } catch (e) {
    sanadLog.error('supply-report', 'failed', e);
    return NextResponse.json({ error: 'report failed' }, { status: 500 });
  }
}
