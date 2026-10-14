import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { resolveMapCoordinates } from '@/lib/attendance/location-ref';

// POST /api/attendance/resolve-map-link { url } → { lat, lng }
// اللينك المختصر (maps.app.goo.gl) اللي الموظف بيبعته من موبايله مفيهوش إحداثيات —
// جوجل بيحطها في عنوان التحويل، والمتصفح مبيقدرش يقراه. فالسيرفر بيفتحه بداله.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const op = await requireCapability(request, 'attendance.manage');
  if (op instanceof NextResponse) return op;

  const body = (await request.json().catch(() => ({}))) as { url?: unknown };
  const url = typeof body.url === 'string' ? body.url.trim().slice(0, 2000) : '';
  if (!/^https:\/\//.test(url)) return NextResponse.json({ error: 'bad-url' }, { status: 400 });

  try {
    const coords = await resolveMapCoordinates(url);
    if (!coords) return NextResponse.json({ error: 'no-coordinates' }, { status: 422 });
    return NextResponse.json({ ok: true, ...coords });
  } catch (err) {
    console.error('[attendance/resolve-map-link] error', err);
    return NextResponse.json({ error: 'resolve-failed' }, { status: 502 });
  }
}
