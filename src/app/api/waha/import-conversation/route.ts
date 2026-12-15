import { safeErrorDetail } from '@/lib/sanad/redact';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { isWahaConfigured, wahaFetchChatMessages } from '@/lib/gateway/waha-client';
import { saveHistoricalGatewayMessage } from '@/lib/gateway/save';
import { normalizePhoneForConversationId, toWahaChatId } from '@/lib/gateway/normalize';
import { canAccessConversationBrand } from '@/lib/whatsapp/brand-access';
import { rateLimit } from '@/lib/rate-limiter';
import type { WahaMessagePayload, WahaWebhookEnvelope } from '@/lib/types/gateway';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // a WEBJS store-walk for a few hundred messages can take a while

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 300;          // ceiling per call — covers ~all real chats; keeps fetch+save under 60s
const FETCH_TIMEOUT_MS = 30000; // < maxDuration so the sequential save loop keeps headroom
const SAVE_BUDGET_MS = 48000;   // stop the save loop before Vercel's 60s kill and return gracefully;
                                // the client re-clicks to finish the rest (dedup makes that cheap)

// POST /api/waha/import-conversation — on-demand backfill of ONE gateway conversation's history.
// The moderator opens a thread whose older messages the paced cron hasn't reached yet and clicks
// "import history"; we pull that chat's most-recent `limit` messages straight from WAHA and save
// them via the same deduped, unread-safe historical path the cron uses.
//
// SECURITY (mirrors /api/waha/send C0): session/phone/brand are derived from the EXISTING
// gateway_conversations doc — never from client input — and the caller is brand-gated, so a
// scoped moderator can't import another brand's thread or craft an arbitrary chat id.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;

  // Per-operator throttle: each call triggers a WAHA store-walk + a burst of Firestore writes, so
  // cap how fast one operator can fire it (the client's disabled-button guard is trivially bypassed).
  const rl = rateLimit(`waha-import:${auth.uid}`, { maxRequests: 8, windowMs: 60_000 });
  if (rl) return rl;

  if (!isWahaConfigured()) {
    return NextResponse.json({ error: 'WAHA غير مهيأ على الخادم' }, { status: 503 });
  }

  let body: { conversationId?: string; limit?: number };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const conversationId = String(body.conversationId || '');
  if (!conversationId) return NextResponse.json({ error: 'conversationId required' }, { status: 400 });
  const limit = Math.min(MAX_LIMIT, Math.max(20, Number(body.limit) || DEFAULT_LIMIT));

  // The conversation doc is the authorization anchor — it must already exist.
  const convRef = getAdminDb().collection('gateway_conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists) return NextResponse.json({ error: 'conversation not found' }, { status: 404 });
  const conv = convSnap.data() as {
    channelNumberId?: string; clientPhone?: string; brandId?: string; channelNumberDisplay?: string;
    sanad?: { protected?: boolean };
  };

  if (conv.sanad?.protected === true) {
    return NextResponse.json({ error: 'sanad_protected' }, { status: 409 });
  }

  const session = String(conv.channelNumberId || '');
  const phone = normalizePhoneForConversationId(conv.clientPhone);
  if (!session || !phone) {
    return NextResponse.json({ error: 'conversation missing session/phone' }, { status: 422 });
  }
  const brandId = conv.brandId || 'unknown';

  // Brand gate: managers + unscoped moderators pass; a scoped moderator only for its own brand(s).
  // requireOperator doesn't surface allowedBrands, so read it off the caller's user doc.
  const userSnap = await getAdminDb().collection('users').doc(auth.uid).get();
  const allowedBrands = userSnap.data()?.allowedBrands as string[] | undefined;
  // …or it's their own customer in a brand taken away from them (owner decision Oct-2026).
  if (!canAccessConversationBrand({ uid: auth.uid, role: auth.role, allowedBrands }, brandId, convSnap.data())) {
    return NextResponse.json({ error: 'forbidden_brand' }, { status: 403 });
  }

  const chatId = toWahaChatId(phone);
  let raw: Record<string, unknown>[];
  try {
    raw = await wahaFetchChatMessages(session, chatId, limit, FETCH_TIMEOUT_MS);
  } catch (e) {
    console.error('[waha-import] fetch failed', safeErrorDetail(e));
    return NextResponse.json({ error: 'تعذّر جلب المحادثة من واتساب' }, { status: 502 });
  }

  // wahaFetchChatMessages swallows timeouts/errors → []. Distinguish "unreachable" from "empty"
  // as best we can: an established thread with zero returned messages is almost always a transient
  // WAHA/WEBJS read failure, so surface it as retryable rather than a misleading "0 imported".
  if (raw.length === 0) {
    return NextResponse.json({
      ok: true, fetched: 0, saved: 0, duplicate: 0, skipped: 0, reachedCap: false,
      note: 'لم تُرجِع واتساب أي رسائل — قد تكون المحادثة فارغة أو الخادم غير متاح مؤقتًا، جرّب تاني.',
    });
  }

  const started = Date.now();
  let saved = 0, duplicate = 0, skipped = 0, partial = false;
  for (const m of raw) {
    // Time budget: bail before Vercel kills the function mid-loop. We've committed everything saved
    // so far (each save is atomic + deduped), so returning `partial` lets the client resume safely.
    if (Date.now() - started > SAVE_BUDGET_MS) { partial = true; break; }
    const p = m as unknown as WahaMessagePayload;
    const env: WahaWebhookEnvelope<WahaMessagePayload> = {
      id: `import_${session}_${String(p.id || Math.random())}`,
      timestamp: Date.now(),
      event: 'message',
      session,
      metadata: brandId ? { brandId } : {},
      me: null,
      payload: p,
    };
    // ctx passed on every message → skips a per-message gateway_sessions read (N fewer reads).
    const r = await saveHistoricalGatewayMessage(env, {
      brandId,
      channelNumberDisplay: conv.channelNumberDisplay ?? null,
    }).catch(() => 'skipped' as const);
    if (r === 'saved') saved++;
    else if (r === 'duplicate') duplicate++;
    else skipped++;
  }

  // reachedCap: the fetch returned the full requested limit ⇒ still-older messages may exist beyond
  //   this recent tail; the client deepens the next pull (unless we're already at the ceiling).
  // atCeiling: limit is at MAX_LIMIT ⇒ WAHA's most-recent-N endpoint can't reach further back, so
  //   the client shows an honest "oldest available" message instead of "fully up to date".
  // partial: the time budget stopped the save loop early ⇒ the client re-clicks to finish the rest.
  return NextResponse.json({
    ok: true, fetched: raw.length, saved, duplicate, skipped,
    reachedCap: raw.length >= limit, atCeiling: limit >= MAX_LIMIT, partial, session,
  });
}
