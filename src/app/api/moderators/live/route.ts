import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getLiveModeratorsSnapshot } from '@/lib/moderators/live-snapshot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;

  try {
    const payload = await getLiveModeratorsSnapshot();
    return NextResponse.json({ ok: true, ...(payload as object) });
  } catch (err) {
    console.error('[moderators/live] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
