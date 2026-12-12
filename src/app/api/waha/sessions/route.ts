import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { requireOperator, requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { wahaSessionApi } from '@/lib/gateway/waha-client';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';

export const dynamic = 'force-dynamic';

// Add/remove WhatsApp numbers is ADMIN-only (D4).

/**
 * بيحوّل `http://user:pass@host:port` لشكل `config.proxy` اللي WAHA بيفهمه.
 * بيرجّع `undefined` لو الصيغة غلط — أحسن من إننا نبعت إعداد بايظ ونفشل الربط.
 */
function parseProxyUrl(raw: string): { server: string; username?: string; password?: string } | undefined {
  try {
    const u = new URL(raw);
    if (!u.hostname) return undefined;
    return {
      server: `${u.hostname}:${u.port || (u.protocol === 'https:' ? '443' : '80')}`,
      ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
      ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    };
  } catch {
    console.error('[waha-sessions] WAHA_PROXY_* صيغته غلط — اتجاهل');
    return undefined;
  }
}

// GET /api/waha/sessions — list connected numbers (WAHA live status + our brand/label metadata).
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  try {
    const live = await wahaSessionApi('GET', '/api/sessions?all=true', undefined, 12000);
    if (!live.ok) {
      return NextResponse.json({ error: 'waha unreachable', sessions: [] }, { status: 502 });
    }
    const liveArr = Array.isArray(live.data) ? (live.data as Array<Record<string, unknown>>) : [];
    const metaSnap = await getAdminDb().collection('gateway_sessions').get();
    const meta = new Map(metaSnap.docs.map((d) => [d.id, d.data()]));
    const sessions = liveArr.map((s) => {
      const name = String(s.name || '');
      const m = meta.get(name) || {};
      const me = (s.me as { id?: string; pushName?: string } | null) || null;
      return {
        name,
        status: s.status,
        engine: (s.engine as { engine?: string } | undefined)?.engine || m.engine || null,
        me: me?.id || null,
        pushName: me?.pushName || null,
        brandId: m.brandId || (s.metadata as { brandId?: string } | undefined)?.brandId || 'unknown',
        label: m.label || null,
      };
    });
    return NextResponse.json({ sessions });
  } catch (e) {
    console.error('[waha-sessions] list failed', e);
    return NextResponse.json({ error: 'waha unreachable', sessions: [] }, { status: 502 });
  }
}

// POST /api/waha/sessions — create + start a new session (scan follows via /qr or /pairing).
export async function POST(request: NextRequest) {
  const auth = await requireCapability(request, 'settings.whatsapp');
  if (auth instanceof NextResponse) return auth;

  let body: { brandId?: string; label?: string; engine?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const brandId = String(body.brandId || '').trim();
  if (!brandId) return NextResponse.json({ error: 'brandId required' }, { status: 400 });
  // 'global' is reserved for the official channels' shared library/quick-replies (Phase-4 review).
  if (brandId.toLowerCase() === 'global') return NextResponse.json({ error: 'brandId "global" is reserved' }, { status: 400 });
  const label = String(body.label || '').trim() || brandId;
  // The slug MUST stay non-empty: an all-non-ASCII brandId (e.g. "مكة") would otherwise yield
  // "gw__<hex>" — a '__' that breaks the markRead id validator (which splits conversation ids on
  // '__'). '|| brand' guarantees the session name never contains '__' (Phase-4 trace).
  const brandSlug = brandId.replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'brand';
  const name = `gw_${brandSlug}_${crypto.randomBytes(4).toString('hex')}`;

  // Fail-closed & symmetric with the webhook: never create a session whose inbound would be rejected
  // (missing HMAC key) or delivered to an ephemeral/unknown host (Phase-2 review M4/M7). Require an
  // explicit stable public WAHA_HOOK_URL — do NOT derive it from the admin's browser origin.
  const hookUrl = (process.env.WAHA_HOOK_URL || '').trim();
  const hmacKey = (process.env.WAHA_WEBHOOK_HMAC_KEY || '').trim();
  if (!hookUrl || !hmacKey) {
    console.error('[waha-sessions] WAHA_HOOK_URL / WAHA_WEBHOOK_HMAC_KEY not configured — refusing create');
    return NextResponse.json(
      { error: 'gateway not configured (set WAHA_HOOK_URL + WAHA_WEBHOOK_HMAC_KEY)' },
      { status: 503 },
    );
  }

  // ── بروكسي لكل رقم (خطوة 4 من خطة التوسّع) ────────────────────────────────
  //
  // ⚠️ ليه ده مهم أكتر من أي تغيير مكتبة: كل أرقامنا دلوقتي على **VPS واحد بـIP
  // واحد**، و Meta بتربط الحسابات بالـIP والبصمة وتعمل حظر متسلسل — يعني حظر رقم
  // واحد ممكن ياخد الباقي معاه. البحث الأصلي للبوابة حدّد المعادلة الآمنة:
  // **رقم واحد : بروكسي واحد : بصمة واحدة**.
  //
  // بيتقري من `WAHA_PROXY_<LABEL>` (مثلاً `WAHA_PROXY_38`) أو `WAHA_PROXY_DEFAULT`.
  // الصيغة: `http://user:pass@host:port`. مفيش متغيّر = مفيش بروكسي (السلوك الحالي)،
  // فالأرقام القايمة مش هتتأثر لحد ما المالك يظبط البروكسيهات.
  const proxyUrl = (
    process.env[`WAHA_PROXY_${label.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`] ||
    process.env.WAHA_PROXY_DEFAULT ||
    ''
  ).trim();

  const config: Record<string, unknown> = {
    metadata: { brandId, label },
    ...(proxyUrl ? { proxy: parseProxyUrl(proxyUrl) } : {}),
    webhooks: [
      {
        url: hookUrl,
        // message.any = capture phone-sent (fromMe) replies.
        // Delivery acks are handled only for allowlisted Sanad sessions.
        events: ['session.status', 'message', 'message.any', ...(parseGatewaySessions(process.env).has(name) ? ['message.ack'] : [])],
        hmac: { key: hmacKey },
        retries: { policy: 'exponential', delaySeconds: 2, attempts: 15 },
      },
    ],
  };

  try {
    const res = await wahaSessionApi('POST', '/api/sessions', { name, start: true, config }, 30000);
    if (!res.ok) {
      console.error('[waha-sessions] create failed', res.status, res.data);
      return NextResponse.json({ error: 'waha create failed' }, { status: 502 });
    }
    await getAdminDb().collection('gateway_sessions').doc(name).set(
      {
        name,
        brandId,
        label,
        engine: body.engine || 'WEBJS',
        status: 'STARTING',
        createdBy: auth.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      },
      { merge: true },
    );
    return NextResponse.json({ ok: true, name });
  } catch (e) {
    console.error('[waha-sessions] create failed', e);
    return NextResponse.json({ error: 'create failed' }, { status: 502 });
  }
}

// DELETE /api/waha/sessions?name=...[&force=1] — full teardown (unlink + remove config + our doc).
//
// GUARDED: deleting a session that still owns conversations is what orphaned number 63's 325 threads
// (Aug-16-2026). Conversation ids are `{sessionName}__{phone}`, and re-adding the same phone mints a
// NEW random name — so the history can never re-attach and every reply 422s. Deleting is therefore
// ONLY for retiring a number for good; to recover a dropped one use /api/waha/sessions/reconnect,
// which keeps the name. Enforced server-side (not just in the dialog) so no caller can skip it.
export async function DELETE(request: NextRequest) {
  const auth = await requireCapability(request, 'settings.whatsapp');
  if (auth instanceof NextResponse) return auth;
  const name = request.nextUrl.searchParams.get('name') || '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) return NextResponse.json({ error: 'name required' }, { status: 400 });

  if (request.nextUrl.searchParams.get('force') !== '1') {
    // A failed count must NOT silently open the gate — treat it as "unknown, refuse" and say so.
    let convCount: number | null = null;
    try {
      const agg = await getAdminDb()
        .collection('gateway_conversations')
        .where('channelNumberId', '==', name)
        .count()
        .get();
      convCount = agg.data().count;
    } catch (e) {
      console.error('[waha-sessions] conversation count failed', e);
    }
    if (convCount === null) {
      return NextResponse.json(
        { error: 'تعذّر التأكد من عدد المحادثات المرتبطة بالرقم — حاول تاني قبل الحذف.' },
        { status: 503 },
      );
    }
    if (convCount > 0) {
      return NextResponse.json(
        {
          error: `الرقم ده عليه ${convCount} محادثة. حذفه هيفصلها نهائيًا عن الرقم — ولو ضفت نفس الرقم تاني هيتعمله اسم جلسة جديد والمحادثات دي مش هترجع تتربط بيه، والرد عليها هيفشل. لو الرقم بس واقع أو مش شغال، استخدم «إعادة تشغيل» أو «إعادة ربط» بدل الحذف.`,
          conversationCount: convCount,
          requiresForce: true,
        },
        { status: 409 },
      );
    }
  }

  let wahaDeleted = false;
  try {
    const removed = await wahaSessionApi('DELETE', `/api/sessions/${encodeURIComponent(name)}`, undefined, 20000);
    if (removed.ok || removed.status === 404) {
      const check = await wahaSessionApi('GET', `/api/sessions/${encodeURIComponent(name)}`, undefined, 12000);
      wahaDeleted = check.status === 404;
    }
  } catch { /* Preserve the local record whenever deletion cannot be verified. */ }
  if (!wahaDeleted) return NextResponse.json({ ok: false, error: 'waha_delete_failed',
    wahaDeleted: false, archived: false }, { status: 502 });
  let archived = false;
  try {
    // MOVE the number's record into gateway_sessions_archive (one atomic batch) instead of
    // deleting it — owner rule (Oct 2026). Its label/phone/brand mapping stays recoverable,
    // and the eight readers of gateway_sessions keep seeing only live numbers.
    const db = getAdminDb();
    const ref = db.collection('gateway_sessions').doc(name);
    const prev = await ref.get();
    if (prev.exists) {
      const batch = db.batch();
      batch.set(db.collection('gateway_sessions_archive').doc(`${name}_${Date.now()}`), {
        ...prev.data(),
        sessionName: name,
        removedAt: Timestamp.now(),
        removedBy: auth.uid,
      });
      batch.delete(ref);
      await batch.commit();
      archived = true;
    }
  } catch {
    return NextResponse.json({ ok: false, error: 'archive_failed', wahaDeleted: true, archived: false }, { status: 500 });
  }
  return NextResponse.json({ ok: true, wahaDeleted: true, archived, archiveOutcome: archived ? 'archived' : 'already_absent' });
}
