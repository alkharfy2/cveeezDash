import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadLog } from '@/lib/sanad/redact';
import { EXPORT_CAP, exportTalent, loadTalentPool, recentRequests, REQUEST_STATUSES, setRequestStatus, setTalentOut } from '@/lib/sanad/talent/pool';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const convId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('export'), ids: z.array(convId).min(1).max(EXPORT_CAP), company: z.string().trim().min(2).max(120),
    jobTitle: z.string().trim().max(120).default('') }).strict(),
  z.object({ action: z.literal('out'), id: convId, out: z.boolean() }).strict(),
  z.object({ action: z.literal('request'), id: convId, status: z.enum(REQUEST_STATUSES) }).strict(),
]);

function failure() {
  sanadLog.error('talent:admin', 'request failed');
  return NextResponse.json({ error: 'talent_failed' }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const db = getAdminDb();
    const [pool, requests] = await Promise.all([loadTalentPool(db), recentRequests(db)]);
    return NextResponse.json({ ...pool, requests }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return failure(); }
}

export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  let raw: unknown;
  try { raw = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  const body = parsed.data, db = getAdminDb(), nowMs = Date.now();
  try {
    if (body.action === 'export') {
      const file = await exportTalent(db, { ids: body.ids, company: body.company, jobTitle: body.jobTitle, byUid: op.uid, nowMs });
      if (!file.ok) return NextResponse.json({ error: file.error }, { status: 409 });
      const book = XLSX.utils.book_new(), sheet = XLSX.utils.json_to_sheet(file.rows);
      sheet['!cols'] = Object.keys(file.rows[0]).map(name => ({ wch: name === 'نبذة' ? 60 : 20 }));
      book.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(book, sheet, 'مرشحين');
      return new NextResponse(new Uint8Array(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer), { headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename="cveeez-candidates.xlsx"',
        'x-talent-count': String(file.rows.length), 'x-talent-skipped': String(file.skipped), 'x-talent-no-phone': String(file.noPhone) } });
    }
    const done = body.action === 'out' ? await setTalentOut(db, { id: body.id, out: body.out, byUid: op.uid, nowMs })
      : await setRequestStatus(db, { id: body.id, status: body.status, byUid: op.uid, nowMs });
    return done ? NextResponse.json({ status: 'ok' }) : NextResponse.json({ error: 'not_found' }, { status: 404 });
  } catch { return failure(); }
}
