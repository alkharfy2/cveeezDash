import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit } from '@/lib/rate-limiter';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { getBrandRegistry } from '@/lib/brands/server';
import { canAccessBrand, conversationBrand, ownsConversation } from '@/lib/whatsapp/brand-access';
import { transcribeAndStore } from '@/lib/transcribe-message';
import { R2_PUBLIC_URL } from '@/lib/r2';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // download + Whisper on a long voice note can take a while

// Manual re-transcription of ONE voice note, triggered by the «فرّغ الصوت» button under an audio
// bubble that has no 📝 line yet. The transcript is written by the shared helper rather than by a
// per-channel path, so this covers the official cveeez line, Messenger, and the WAHA gateway.
//
// NOT the promptmaster/sales line: its webhook never re-hosts inbound media (whatsapp-sales-
// firestore.ts stores a bare Meta `mediaId`, no URL), so there are no bytes to transcribe and the
// button is hidden there. Covering it means re-hosting sales media on arrival first — a change to
// the sales webhook, not to this route.
//
// SECURITY: the message doc is the authorization anchor — the channel decides the collection, and
// the brand is derived from the STORED doc (never client input), so a brand-scoped moderator can't
// transcribe another brand's audio. Admin SDK is required: firestore.rules make the message
// transcripts immutable from the client (they are the evidence trail for quality reviews).
const MAX_ATTEMPTS = 10; // stops a stuck message from being re-billed forever; admins may override

// SSRF guard. `content.mediaUrl` is server-written on every real path, but firestore.rules let a
// moderator CREATE whatsapp_messages / sales_whatsapp_messages docs from the client with arbitrary
// fields — so a forged doc could otherwise steer this route's server-side fetch at an internal
// address. Only hosts we ourselves publish media to are fetchable. This mirrors the rule the
// gateway media downloader already states in src/lib/gateway/waha-client.ts:138.
function isFetchableMediaUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  // Derived from the single source of truth in src/lib/r2.ts — reading the env var directly here
  // would silently drift (only NEXT_PUBLIC_R2_PUBLIC_URL is ever set in this project).
  const r2Host = (() => {
    try {
      return new URL(R2_PUBLIC_URL).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (r2Host && host === r2Host) return true;                 // our own R2 bucket (all WhatsApp media)
  if (host === 'lookaside.fbsbx.com') return true;            // Messenger attachment CDN
  if (/(^|\.)fbcdn\.net$/.test(host)) return true;            // Facebook/Messenger CDN
  if (/(^|\.)whatsapp\.net$/.test(host)) return true;         // Meta media CDN
  return false;
}

export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;

  // Each call costs a media download + a paid speech-to-text inference, so throttle per operator
  // (the button's own disabled state is trivially bypassed).
  const rl = rateLimit(`transcribe-msg:${auth.uid}`, { maxRequests: 20, windowMs: 60_000 });
  if (rl) return rl;

  let body: { channel?: string; messageId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const channel = String(body.channel || '') as WhatsAppChannel;
  const messageId = String(body.messageId || '');
  // hasOwn, not a bare index: `CHANNELS['constructor']` would otherwise resolve off the prototype
  // and sail past this guard with an undefined collection name.
  if (!Object.prototype.hasOwnProperty.call(CHANNELS, channel)) {
    return NextResponse.json({ error: 'قناة غير معروفة' }, { status: 400 });
  }
  const chConfig = CHANNELS[channel];
  // Firestore doc ids: no empty string, no '/', no '.'/'..' path segments.
  if (!messageId || messageId.includes('/') || messageId === '.' || messageId === '..' || messageId.length > 1500) {
    return NextResponse.json({ error: 'messageId غير صالح' }, { status: 400 });
  }

  const db = getAdminDb();
  const msgRef = db.collection(chConfig.messagesCollection).doc(messageId);
  const msgSnap = await msgRef.get();
  if (!msgSnap.exists) return NextResponse.json({ error: 'الرسالة غير موجودة' }, { status: 404 });

  const msg = msgSnap.data() as {
    type?: string;
    conversationId?: string;
    brandId?: string;
    channelNumberId?: string;
    providerMessageId?: string;
    transcriptionAttempts?: number;
    privacy?: string;
    timestamp?: { toMillis?: () => number };
    content?: { mediaUrl?: string; storedMediaUrl?: string; mimeType?: string; fileName?: string; transcription?: string };
  };

  if (channel === 'gateway' && msg.privacy === 'sanad') {
    return NextResponse.json({ error: 'sanad_protected' }, { status: 403 });
  }

  if (msg.type !== 'audio') {
    return NextResponse.json({ error: 'هذه الرسالة ليست رسالة صوتية' }, { status: 422 });
  }

  // Brand gate (per-brand access control): managers + unscoped moderators pass; a scoped
  // moderator only for its own brand(s). requireOperator doesn't surface allowedBrands.
  const brand = conversationBrand(channel, msg.brandId, await getBrandRegistry());
  const userSnap = await db.collection('users').doc(auth.uid).get();
  const allowedBrands = userSnap.data()?.allowedBrands as string[] | undefined;
  if (!canAccessBrand({ role: auth.role, allowedBrands }, brand)) {
    // Their own customer in a brand taken away from them stays workable (owner decision Oct-2026).
    const convId = String(msg.conversationId || '');
    const conv = convId && !convId.includes('/') ? (await db.collection(chConfig.conversationsCollection).doc(convId).get()).data() : undefined;
    if (!ownsConversation(auth.uid, conv)) return NextResponse.json({ error: 'forbidden_brand' }, { status: 403 });
  }

  // Idempotent: already transcribed → just hand back what we have (no second inference billed).
  const existing = (msg.content?.transcription || '').trim();
  if (existing) return NextResponse.json({ ok: true, transcription: existing, alreadyDone: true });

  const attempts = msg.transcriptionAttempts ?? 0;
  if (attempts >= MAX_ATTEMPTS && !can(auth.access ?? auth, 'settings.whatsapp')) {
    return NextResponse.json(
      { error: 'تم تجاوز عدد محاولات التفريغ لهذه الرسالة — كلّم الأدمن' },
      { status: 429 },
    );
  }

  // Resolve the audio bytes. Gateway media can still be pending (the R2 download runs post-200 and
  // its instance may have been reclaimed) — recover it here so the button also fixes that case,
  // instead of failing until the 10-minute retry cron happens to catch up.
  let audioUrl = msg.content?.storedMediaUrl || msg.content?.mediaUrl || null;
  if (!audioUrl && channel === 'gateway' && msg.channelNumberId && msg.providerMessageId) {
    try {
      const { downloadWahaMediaToR2, isWahaConfigured } = await import('@/lib/gateway/waha-client');
      if (isWahaConfigured()) {
        const { updateGatewayMessageMedia } = await import('@/lib/gateway/save');
        const stored = await downloadWahaMediaToR2(
          msg.channelNumberId,
          msg.providerMessageId,
          msg.content?.fileName ?? null,
          msg.content?.mimeType ?? null,
        );
        if (stored) {
          await updateGatewayMessageMedia(messageId, stored);
          audioUrl = stored;
        }
      }
    } catch (e) {
      console.warn('[transcribe-message] gateway media recovery failed', messageId, e);
    }
  }

  if (!audioUrl) {
    return NextResponse.json({ error: 'الملف الصوتي غير متاح — لم يُحفظ على الخادم' }, { status: 422 });
  }
  if (!isFetchableMediaUrl(audioUrl)) {
    console.warn('[transcribe-message] refused non-allowlisted media host', messageId, audioUrl.slice(0, 120));
    return NextResponse.json({ error: 'مصدر الملف الصوتي غير موثوق' }, { status: 422 });
  }

  // Distinguish "no speech-to-text credentials on the server" from "the engines ran and failed" —
  // otherwise a missing GROQ/Gemini key looks to the moderator like a flaky voice note, and every
  // click burns an attempt off MAX_ATTEMPTS for a reason no retry can ever fix.
  const { isTranscribeConfigured } = await import('@/lib/audio-transcribe');
  if (!isTranscribeConfigured()) {
    return NextResponse.json({ error: 'خدمة التفريغ غير مهيأة على الخادم — مفتاح API ناقص' }, { status: 503 });
  }

  const result = await transcribeAndStore({
    messagesCollection: chConfig.messagesCollection,
    messageDocId: messageId,
    audioUrl,
    mimeType: msg.content?.mimeType,
    conversationsCollection: chConfig.conversationsCollection,
    conversationId: msg.conversationId,
    messageTsMs: msg.timestamp?.toMillis?.() ?? 0,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: 'فشل التفريغ — خدمة التفريغ لم تُرجع نص، جرّب تاني بعد شوية', reason: result.reason },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true, transcription: result.transcription });
}
