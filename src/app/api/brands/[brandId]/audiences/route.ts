import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { getBrandRegistry } from '@/lib/brands/server';
import { brandIdSchema } from '@/lib/brands/mutations';
import { buildExclusionReport, exclusionCsv, type ExclusionEntry } from '@/lib/brands/exclusion-audience';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Admin only. Each report reads the month's conversations (a few thousand reads), so it runs on a click, never on open. */
async function guard(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const actor = await requireCapability(request, 'brands.manage');
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'جمهور الاستبعاد للمدير فقط' }, { status: 403 });
  const id = brandIdSchema.safeParse((await context.params).brandId);
  const brand = id.success ? (await getBrandRegistry()).find(b => b.id === id.data) : undefined;
  if (!brand) return NextResponse.json({ error: 'البراند غير موجود' }, { status: 400 });
  return { actor, brand };
}
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'الشهر بالشكل YYYY-MM');
/** The browser gets names, the last 4 digits and dates — never a full or hashed phone. */
const forView = (e: ExclusionEntry) => ({ conversationId: e.conversationId, channel: e.channel, name: e.name, phoneLast4: e.phoneLast4, at: e.at, reason: e.reason, detail: e.detail });

export async function GET(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const g = await guard(request, context);
  if (g instanceof NextResponse) return g;
  const url = new URL(request.url);
  const m = month.safeParse(url.searchParams.get('month'));
  if (!m.success) return NextResponse.json({ error: m.error.issues[0].message }, { status: 400 });
  try {
    const db = getAdminDb();
    const report = await buildExclusionReport(db, g.brand.id, m.data);
    if (url.searchParams.get('format') === 'csv') {
      return new NextResponse(exclusionCsv(report), { headers: {
        'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="exclusion-${g.brand.id}-${m.data}.csv"`,
      } });
    }
    const audience = (await db.collection('gateway_brands').doc(g.brand.id).get()).data()?.exclusionAudience;
    return NextResponse.json({
      month: report.month, scanned: report.scanned, checkedThreads: report.checkedThreads, truncated: report.truncated,
      lost: report.lost.map(forView), oneQuestion: report.oneQuestion.map(forView), unqualified: report.unqualified.map(forView),
      audience: audience ? { id: audience.id, lastSyncAt: audience.lastSyncAt?.toDate?.().toISOString() ?? null, lastCount: audience.lastCount ?? null } : null,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[brands/audiences] report failed', e);
    return NextResponse.json({ error: 'تعذر تجهيز التقرير' }, { status: 500 });
  }
}

export async function POST(request: Request, context: { params: Promise<{ brandId: string }> }) {
  const g = await guard(request, context);
  if (g instanceof NextResponse) return g;
  const body = z.object({ action: z.literal('sync'), month }).safeParse(await request.json().catch(() => ({})));
  if (!body.success) return NextResponse.json({ error: body.error.issues[0].message }, { status: 400 });
  try {
    const db = getAdminDb();
    const report = await buildExclusionReport(db, g.brand.id, body.data.month);
    const { syncExclusionAudience } = await import('@/lib/brands/meta-audience');
    const result = await syncExclusionAudience(db, g.brand.id, g.brand.label || g.brand.id, [...report.lost, ...report.oneQuestion, ...report.unqualified].map(e => e.phoneHash));
    await db.collection('audit_log').add({ action: 'brands.audience.sync', actorUid: g.actor.uid, actorName: g.actor.name ?? null, targetCollection: 'gateway_brands', targetId: g.brand.id, after: { month: body.data.month, ok: result.ok, sent: result.sent ?? 0, error: result.error ?? null }, at: new Date() });
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (e) {
    console.error('[brands/audiences] sync failed', e);
    return NextResponse.json({ error: 'تعذرت المزامنة' }, { status: 500 });
  }
}
