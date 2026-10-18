import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { sendPushToUsers, getAdminUserIds } from '@/lib/push-fcm';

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

// Events from /opt/waha/selfheal.sh (healed / heal_failed / down_no_fix) and from
// deploy/vps/waha-guard.sh (the rest).
const TITLES: Record<string, string> = {
  healed: '✅ البوابة اتصلّحت تلقائيًا',
  heal_failed: '🚨 البوابة واقعة — الإصلاح التلقائي فشل (محتاجة تدخّل)',
  down_no_fix: '🚨 البوابة واقعة — لسه مفيش نسخة إصلاح من WAHA',
  duplicate_stopped: '🛠️ نسخة بوابة زيادة اتقفلت تلقائيًا',
  stuck_restarted: '🔄 أرقام بوابة كانت معلّقة — اتعمل ريستارت تلقائي',
  stuck_no_fix: '🚨 أرقام البوابة لسه معلّقة — محتاجة تدخّل',
  api_down: '🚨 البوابة (WAHA) مش بترد',
  recovered: '✅ البوابة رجعت تمام',
};

// POST /api/waha/health — the VPS monitors report an event here. Used mainly for the cases they
// CANNOT WhatsApp the owner (WAHA is down / heal failed): admin bell + push (FCM), and a record in
// gateway_health_alerts. Body: { event, message, version? }.
export async function POST(request: NextRequest) {
  if (!authed(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  let body: { event?: string; message?: string; version?: string };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }
  const event = String(body.event || 'info').slice(0, 40);
  const message = String(body.message || '').slice(0, 300);
  const title = TITLES[event] || 'ℹ️ حالة البوابة';
  try {
    const db = getAdminDb();
    const now = Timestamp.now();
    await db.collection('gateway_health_alerts').add({
      event, message, version: body.version ?? null, at: now,
    });
    // Bell too, not only push: on 18-Oct-2026 the whole gateway sat in STARTING for ~45 min and the
    // only signal was moderators' failed sends. Same bell shape as session-alerts.ts.
    const admins = await getAdminUserIds();
    await Promise.all(admins.map((uid) =>
      db.collection('notifications').add({
        userId: uid, title, message: message || title, type: 'system', link: '/dashboard/whatsapp/numbers', isRead: false, createdAt: now,
      }).catch((e) => console.error('[waha-health] bell write failed', e)),
    ));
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
