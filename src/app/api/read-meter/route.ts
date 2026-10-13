import { NextResponse } from 'next/server';
import { requireCapability, requireStaff } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { nextYmd } from '@/lib/kpi/cycle';
import { businessYmd } from '@/lib/tz';
import { READ_METER_COLLECTION, pendingReadCounts, recordReads } from '@/lib/server/read-meter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KEY_RE = /^\/[\w\-/:[\].]{0,120}\|[\w\-?]{1,80}\|live$/;

/** Browser tabs report the reads their own listeners were billed for (see read-meter-client). */
export async function POST(req: Request) {
  const op = await requireStaff(req);
  if (op instanceof NextResponse) return op;
  const body = await req.json().catch(() => null) as { counts?: Record<string, unknown> } | null;
  const entries = Object.entries(body?.counts ?? {});
  if (entries.length > 300) return NextResponse.json({ error: 'too_many' }, { status: 400 });
  for (const [key, value] of entries) {
    const reads = Number(value);
    if (!KEY_RE.test(key) || !Number.isInteger(reads) || reads <= 0 || reads > 200_000) continue;
    const [page, collection, kind] = key.split('|');
    recordReads('web:' + page, collection, kind, reads);
  }
  return NextResponse.json({ ok: true });
}

/** Admin view: reads per source/collection over the last `days` business days (today included). */
export async function GET(req: Request) {
  const op = await requireCapability(req, 'finance.accounting');
  if (op instanceof NextResponse) return op;
  const days = Math.min(14, Math.max(1, Number(new URL(req.url).searchParams.get('days')) || 1));
  const today = businessYmd();
  const ymds = Array.from({ length: days }, (_, i) => nextYmd(today, -i));
  const snaps = await getAdminDb().getAll(...ymds.map(ymd => getAdminDb().collection(READ_METER_COLLECTION).doc(ymd)));

  const rows = new Map<string, { reads: number; calls: number }>();
  const add = (key: string, reads: number, calls: number) => {
    const row = rows.get(key) ?? { reads: 0, calls: 0 };
    row.reads += reads; row.calls += calls;
    rows.set(key, row);
  };
  const perDay = snaps.map((snap, i) => {
    const data = snap.data() ?? {};
    const reads = (data.reads ?? {}) as Record<string, number>;
    const calls = (data.calls ?? {}) as Record<string, number>;
    for (const [key, value] of Object.entries(reads)) add(key, Number(value) || 0, Number(calls[key]) || 0);
    return { ymd: ymds[i], total: Number(data.total) || 0 };
  });
  // Not flushed yet (≤3 minutes old) — belongs to today.
  let pendingTotal = 0;
  for (const [key, counter] of Object.entries(pendingReadCounts())) {
    add(key, counter.reads, counter.calls);
    pendingTotal += counter.reads;
  }
  perDay[0].total += pendingTotal;

  return NextResponse.json({
    days: perDay,
    rows: [...rows].map(([key, row]) => {
      const [source, collection, kind] = key.split('|');
      return { source, collection, kind, ...row };
    }).sort((a, b) => b.reads - a.reads),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
