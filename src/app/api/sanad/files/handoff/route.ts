import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import { issueHandoffLink, serveHandoffFile } from '@/lib/gateway/handoff-media';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const denied = () => NextResponse.json({ error: 'الملف خاص أو غير متاح' }, { status: 403 });
export async function POST(request: NextRequest) {
  const staff = await requireOperator(request, { checkRevoked: true });
  if (staff instanceof NextResponse) return staff;
  try {
    const { messageId } = await request.json();
    if (typeof messageId !== 'string' || !messageId || messageId.includes('/')) return denied();
    const url = await issueHandoffLink({ db: getAdminDb(), store: privateR2Store() }, messageId, staff);
    return url ? NextResponse.json({ url }, { headers: { 'Cache-Control': 'private, no-store' } }) : denied();
  } catch { return denied(); }
}
export async function GET(request: NextRequest) {
  const staff = await requireOperator(request, { checkRevoked: true });
  if (staff instanceof NextResponse) return staff;
  try {
    const result = await serveHandoffFile({ db: getAdminDb(), store: privateR2Store() }, request.nextUrl.searchParams.get('token') ?? '', staff);
    return result ? new Response(result.body ? Buffer.from(result.body) : null, { status: result.status, headers: result.headers }) : denied();
  } catch { return denied(); }
}
