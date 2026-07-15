import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';

export const dynamic = 'force-dynamic';

// Shared-secret auth for the VPS self-heal monitor. It authenticates with the SAME WAHA_API_KEY that
// both Vercel and the WAHA container already hold — so there is NO new env var to provision.
function authed(request: NextRequest): boolean {
  const expected = (process.env.WAHA_API_KEY || '').trim();
  if (!expected) return false;
  const got = (request.headers.get('x-api-key') || '').trim();
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// GET /api/waha/health — "pulse": minutes since the newest gateway message (either direction). The
// VPS self-heal monitor polls this cheaply every ~15 min (ZERO WhatsApp cost). A stale pulse is its
// only cue to spend an active probe. Returns a large number when there are no messages at all.
export async function GET(request: NextRequest) {
  if (!authed(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    const snap = await getAdminDb().collection('gateway_messages').orderBy('createdAt', 'desc').limit(1).get();
    const newest = snap.docs[0]?.data()?.createdAt as Timestamp | undefined;
    const ms = newest?.toMillis?.() ?? 0;
    const newestMinsAgo = ms ? Math.round((Date.now() - ms) / 60000) : 999999;
    return NextResponse.json({ ok: true, newestMinsAgo });
  } catch (e) {
    console.error('[waha-health] pulse failed', e);
    return NextResponse.json({ error: 'pulse failed' }, { status: 500 });
  }
}

// POST /api/waha/health — the self-heal monitor reports an event here. Used mainly for the cases the
// monitor CANNOT WhatsApp the owner (WAHA is down / heal failed): we push to admins (FCM) and persist
// a record the dashboard can surface. Body: { event, message, version? }.
export async function POST(request: NextRequest) {
  if (!authed(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  let body: { event?: string; message?: string; version?: string };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }
  const event = String(body.event || 'info').slice(0, 40);
  const message = String(body.message || '').slice(0, 300);
  const title =
    event === 'healed' ? '✅ البوابة اتصلّحت تلقائيًا'
      : event === 'heal_failed' ? '🚨 البوابة واقعة — الإصلاح التلقائي فشل (محتاجة تدخّل)'
        : event === 'down_no_fix' ? '🚨 البوابة واقعة — لسه مفيش نسخة إصلاح من WAHA'
          : 'ℹ️ حالة البوابة';
  try {
    await getAdminDb().collection('gateway_health_alerts').add({
      event, message, version: body.version ?? null, at: Timestamp.now(),
    });
    await sendPushToUsers({
      userIds: [],
      includeAdmins: true,
      title,
      body: message || title,
      link: '/dashboard/whatsapp/numbers',
    });
  } catch (e) {
    console.error('[waha-health] alert failed', e);
    return NextResponse.json({ error: 'alert failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
