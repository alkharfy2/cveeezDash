import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { isOptOutMessage } from '../whatsapp/opt-out';
import { protectedConversation, SANAD_PRIVATE_PREVIEW } from './privacy';
import { assignConversation } from '../whatsapp/assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
// Gateway inbound mapper + save layer. Maps a WAHA `message` webhook → gateway_messages +
// gateway_conversations (their OWN collections, never whatsapp_*). Phase-0 review H1-H8.
//
// Hardening baked in:
//  - skip noise (fromMe / isStatus / group|newsletter|broadcast / system types) BEFORE any work
//  - type read from top-level payload.type (allowlist), NOT `_data.Type`
//  - @lid resolved via the lids API + cache; unresolvable → quarantine (never a lid-keyed thread)
//  - atomic dedup via docRef.create() (not exists()+set())
//  - Firestore Timestamps + set-once firstMessageAt via a transaction
import { randomUUID } from 'node:crypto';
import { comesBack, isStopRequest, isErasureRequest, refusesSharing, searchObjection, withdrawSearch, gmailDisconnectRequest } from '@/lib/sanad/funnel/grammar';
import { CUSTOMER_SAID_NO, TALENT_OPTOUTS, type TalentOptOut } from '@/lib/sanad/talent/optout';
import { recordProtectedInbound } from './retention';
import { conversationIdFor } from '@/lib/sanad/funnel/ids';
import { SANAD_FILE_SUBJECTS_COLLECTION } from '@/lib/sanad/storage/files';
import { getSanadGatewayGate, OFF_GATE, type SanadGatewayGate } from '@/lib/sanad/gateway/config';
import { gatewayInboundId, gatewayMessageRef, gatewayAliasDocId, gatewayWorkId } from '@/lib/sanad/gateway/ids';
import { decideNewConversationOwner, flipToHuman, gatewayErasureActive, isSanadEcho, waitsForPayment, type GatewaySanadField } from '@/lib/sanad/gateway/ownership';
import { asksBeforeErasing } from '@/lib/sanad/funnel/erasure';
import { buildGatewayWorkItem, gatewayInboundKind, SANAD_GATEWAY_WORK_COLLECTION, SANAD_GATEWAY_ALIASES_COLLECTION } from '@/lib/sanad/gateway/work';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { resolveLidToPhone } from './waha-client';
import { extractAdContext } from './ad-context';
import { extractGatewayQuote } from './quote';
import { supersedeGatewaySuggestions } from './gateway-ai';
import { isHumanSender, coverageOnInbound, type OwnableConversation } from '@/lib/whatsapp/ownership';
import {
  normalizePhoneForConversationId,
  isLidJid,
  isNonCustomerJid,
  buildGatewayConversationId,
  buildGatewayLidConversationId,
  lidDigits,
  gatewayDedupKey,
} from './normalize';
import type { WahaWebhookEnvelope, WahaMessagePayload } from '@/lib/types/gateway';
import type { WhatsAppMessageType } from '@/lib/types/whatsapp';

// WAHA payload.type → our WhatsAppMessageType. Only these content types are DISPLAYED.
const TYPE_MAP: Record<string, WhatsAppMessageType> = {
  chat: 'text',
  image: 'image',
  document: 'document',
  ptt: 'audio',
  audio: 'audio',
  video: 'video',
  sticker: 'sticker',
  location: 'location',
  vcard: 'contacts',
  contact: 'contacts',
  contacts: 'contacts',
};

// The VPS self-heal monitor sends a marker message between two of our OWN numbers to probe the
// engine. Those probes must NEVER surface as a customer conversation — drop them on both the inbound
// and phone-outbound paths. Keep this string in sync with /opt/waha/selfheal.sh on the gateway VPS.
export const HEALTHCHECK_MARKER = '__WAHA_HEALTHCHECK__';

// System/protocol types that must NEVER become a bubble (noise). Anything not in TYPE_MAP and
// not here is skipped too (allowlist wins), but listing known ones documents intent.
/**
 * محادثات على مفتاح الرقم اتأكدنا إنها موجودة — عشان لحام lid→رقم يكلّف قراءتين
 * مرة واحدة لكل عميل مش مع كل رسالة. حجم مقيّد؛ الفقد منه بيكلّف إعادة الفحص بس.
 */
const knownPhoneThreads = new Set<string>();
function rememberPhoneThread(id: string): void {
  if (knownPhoneThreads.size > 5000) knownPhoneThreads.clear();
  knownPhoneThreads.add(id);
}

const NOISE_TYPES = new Set([
  'e2e_notification', 'call_log', 'notification_template', 'protocol', 'gp2',
  'ciphertext', 'revoked', 'group_notification',
]);

export type GatewaySaveResult =
  | { saved: false; reason: string }
  | { saved: true; duplicate: true; conversationId: string; sanadWorkId?: string }
  | {
      saved: true;
      duplicate: false;
      conversationId: string;
      brandId: string;
      channelNumberId: string;
      /** الرقم لو WAHA عرف يحلّه — `null` لعميل عنوانه lid بس (شوف `buildGatewayLidConversationId`). */
      customerPhone: string | null;
      /** عنوان الـlid الكامل لما الرقم مش متاح — هو ده اللي بيتبعت عليه الرد. */
      customerLid?: string | null;
      messageDocId: string;
      providerMessageId: string;
      needsMedia: boolean;
      mediaUrl: string | null;
      mediaMime: string | null;
      messageType: WhatsAppMessageType;
      text: string;
      sanad?: { owned: boolean; workId: string | null; inboundId: string | null;
        protected: boolean; control: 'stop' | 'erasure' | 'gmail_disconnect' | null };
    };

export async function saveGatewayInboundMessage(
  env: WahaWebhookEnvelope<WahaMessagePayload>,
  deps?: { sanadGate?: (session: string) => Promise<SanadGatewayGate> },
): Promise<GatewaySaveResult> {
  const session = env.session;
  const p = env.payload;
  if (!session || !p) return { saved: false, reason: 'no_session_or_payload' };

  // ---- skip noise BEFORE any expensive work (review L12) ----
  if (p.fromMe === true) return { saved: false, reason: 'from_me' };
  if (p.isStatus === true) return { saved: false, reason: 'status' };
  if (!p.id) return { saved: false, reason: 'no_id' };
  if ((p.body || '').includes(HEALTHCHECK_MARKER)) return { saved: false, reason: 'healthcheck' };
  const rawFrom = String(p.from || '');
  if (!rawFrom || isNonCustomerJid(rawFrom)) return { saved: false, reason: 'non_customer_jid' };

  const rawType = String(p.type || p._data?.type || p._data?.Type || '').toLowerCase();
  if (NOISE_TYPES.has(rawType)) return { saved: false, reason: `noise:${rawType}` };
  const messageType = TYPE_MAP[rawType];
  if (!messageType) return { saved: false, reason: `unknown_type:${rawType || 'empty'}` };

  const db = getAdminDb();

  // ---- brand from gateway_sessions (authoritative); metadata.brandId is only a hint ----
  let brandId = env.metadata?.brandId || 'unknown';
  // Seed the label from the envelope. Removing a number in the dashboard DELETES its
  // gateway_sessions doc, and the session.status handler then recreates a BARE one (name/status/jid
  // only — no label, no brandId). Reading the doc alone therefore returned null and every message on
  // that number silently lost its «63» badge. WAHA sends the label on every event, so prefer the
  // stored doc but never fall below what the envelope already told us.
  let channelNumberDisplay: string | null = env.metadata?.label || null;
  try {
    const sess = await db.collection('gateway_sessions').doc(session).get();
    if (sess.exists) {
      const sd = sess.data() as { brandId?: string; label?: string; phone?: string } | undefined;
      if (sd?.brandId) brandId = sd.brandId;
      channelNumberDisplay = sd?.label || sd?.phone || channelNumberDisplay;
    }
  } catch {
    /* best-effort */
  }

  const dedupKey = gatewayDedupKey(session, p.id);

  // ---- resolve customer phone (@lid → lids API + cache, else normalize) ----
  const customerPhone = isLidJid(rawFrom)
    ? await resolveLidToPhone(session, rawFrom)
    : normalizePhoneForConversationId(rawFrom);

  // ── العنوان البديل لما الرقم مش متاح (6 سبتمبر 2026) ──────────────────────
  // WAHA بيرد `HTTP 200 {"pn": null}` لأغلب الـlids دلوقتي — الـendpoint شغال
  // بس واتساب مش بيكشف الرقم. القياس على الإنتاج ساعتها: 399 من كل 400 محادثة
  // على أرقام البوابة عنوانها `@lid`، و19 رسالة من 9 عملاء اتحجّرت ومحدش شافها
  // (من ضمنهم عميلة كتبت «لية مش بتردوا على الرسايل»، وتلاتة بيسألوا عن السعر).
  //
  // فبقى عندنا عنوانين: الرقم لو اتحلّ، وإلا الـlid نفسه. الحجر الصحي بقى
  // للحالة اللي **مفيش فيها أي عنوان صالح** بس (جروب/بث/JID مكسور) — وهي
  // الحالة اللي اتعمل عشانها أصلاً.
  const customerLid = lidDigits(rawFrom) ? String(rawFrom) : null;

  if (!customerPhone && !customerLid) {
    // Quarantine — never key a conversation on an unresolved lid; never silently drop (review H1).
    // Do NOT consume the message id here so a later retry can still resolve + thread it.
    // We deliberately do NOT catch this write: returning saved:false makes the route reply 200
    // (WAHA stops retrying), which is ONLY safe once the message is durably in the dead-letter.
    // If the quarantine write fails (e.g. a Firestore write outage), let it throw → the route
    // returns 500 → WAHA retries → the first message of a brand-new @lid customer is not lost.
    // (Phase-4 trace: this mirrors the throw-on-transient in resolveLidToPhone.)
    await db.collection('gateway_quarantine').doc(dedupKey).set(
      {
        id: dedupKey,
        session,
        reason: isLidJid(rawFrom) ? 'unresolved_lid' : 'unnormalizable_from',
        rawFrom,
        providerMessageId: p.id,
        payload: safeJson(p),
        createdAt: Timestamp.now(),
      },
      { merge: true },
    );
    return { saved: false, reason: 'quarantined_unresolved_from' };
  }

  let conversationId = customerPhone
    ? buildGatewayConversationId(session, customerPhone)
    : buildGatewayLidConversationId(session, customerLid as string);
  // ── اللحام: عميل بدأ على الـlid وبعدين WAHA كشف رقمه ────────────────────────
  // زي ما الخط الرسمي بيرجّع عميل «اسم المستخدم» لمحادثته القديمة (identity.ts):
  // لو الرقم اتعرف دلوقتي بس مفيش محادثة على مفتاح الرقم، ومحادثة الـlid بتاعته
  // موجودة، نكمّل عليها — تاريخه يفضل في مكان واحد، والرقم يتسجّل عليها
  // و`phonePending` يتشال. الفحص بيتعمل مرة واحدة لكل عميل (كاش في الذاكرة).
  let adoptedLidThread = false;
  if (customerPhone && customerLid && !knownPhoneThreads.has(conversationId)) {
    const lidThreadId = buildGatewayLidConversationId(session, customerLid);
    const [phoneSnap, lidSnap] = await Promise.all([
      db.collection('gateway_conversations').doc(conversationId).get(),
      db.collection('gateway_conversations').doc(lidThreadId).get(),
    ]);
    if (!phoneSnap.exists && lidSnap.exists) {
      conversationId = lidThreadId;
      adoptedLidThread = true;
    }
    rememberPhoneThread(conversationId);
  }
  const now = Timestamp.now();
  const tsMs = p.timestamp ? p.timestamp * 1000 : Date.now();
  const msgTimestamp = Timestamp.fromMillis(tsMs);
  const senderName = (p._data?.notifyName as string | undefined) || undefined;
  const text = p.body || '';
  const mediaMime = p.media?.mimetype || null;
  const fileName = p.media?.filename || undefined;
  // media messages get downloaded to R2 in after(); flag them so a retry cron can recover any
  // that were lost when the serverless instance was reclaimed before after() ran (Phase-4 review H16).
  const isMediaMsg = messageType !== 'text' && Boolean(p.hasMedia);

  const content: Record<string, unknown> = {};
  if (messageType === 'text') {
    content.text = text;
  } else {
    if (text) content.caption = text; // body = caption for media (NOT the filename — review L11)
    if (mediaMime) content.mimeType = mediaMime;
    if (fileName) content.fileName = fileName;
    // NOTE: we do NOT store the provisional media.url (it defaults to an unreachable
    // http://localhost:3000/...). content.mediaUrl is filled with the R2 url in after().
  }

  const messageData = stripUndef({
    id: dedupKey,
    conversationId,
    // الرقم لو اتحلّ، وإلا عنوان الـlid زي ما جه — عشان الرد يلاقي عنوان يمشي عليه.
    from: customerPhone ?? customerLid,
    to: env.me?.id ? String(env.me.id).split('@')[0] : session,
    direction: 'inbound',
    type: messageType,
    content,
    status: 'delivered',
    timestamp: msgTimestamp,
    metadata: senderName ? { profileName: senderName } : {},
    createdAt: now,
    updatedAt: FieldValue.serverTimestamp(),
    transport: 'gateway',
    brandId,
    channelNumberId: session,
    channelNumberDisplay,
    providerMessageId: p.id,
    dedupKey,
    // present (=== true) ONLY on media messages awaiting R2 download → the retry cron queries this.
    mediaPending: isMediaMsg || undefined,
  });

  // ---- message dedup + conversation upsert in ONE atomic transaction (Phase-1 review H1) ----
  // Doing both together means a mid-write failure rolls BOTH back, so a WAHA retry re-drives the
  // whole thing (never a message orphaned with no conversation / no media schedule).
  const msgRef = db.collection('gateway_messages').doc(dedupKey);
  const convRef = db.collection('gateway_conversations').doc(conversationId);
  const preview = messageType === 'text' ? text.slice(0, 120) : `[${messageType}]`;
  const commonConv = stripUndef({
    id: conversationId,
    // الاسم الظاهر على واتساب هو كل اللي عندنا عن عميل بلا رقم — من غيره الصف
    // بيبان فاضي في الإنبوكس والمودريتور ما يعرفش هو بيكلم مين.
    clientName: senderName || customerPhone || 'عميل واتساب (بلا رقم)',
    // ⚠️ قاعدة Phase-0 محفوظة بالحرف: الـlid **عمره ما** يتخزّن في خانة الرقم.
    // مفيش رقم = `clientPhone` بتفضل فاضية، والعنوان بيتخزّن في `clientLid`.
    clientPhone: customerPhone ? `+${customerPhone}` : null,
    clientLid: customerLid ?? undefined,
    // عَلَم للبحث لاحقًا: المحادثات اللي محتاجة رقم لو WAHA كشفه بعدين —
    // وبيتشال فعليًا لما محادثة lid تتبنّى رقمها (اللحام فوق).
    phonePending: customerPhone ? (adoptedLidThread ? FieldValue.delete() : undefined) : true,
    lastMessage: preview,
    lastMessageAt: msgTimestamp,
    lastMessageDirection: 'inbound',
    lastInboundAt: msgTimestamp, // Customer replies stop follow-ups; lastMessageAt also moves on our replies.
    status: 'active',
    updatedAt: now,
    isInServiceWindow: true,
    transport: 'gateway',
    brandId,
    channelNumberId: session,
    channelNumberDisplay,
  });
  // ── تغطية الشيفت على البوابة (سبتمبر 2026) ─────────────────────────────────
  //
  // البوابة بقى عليها حصرية من سبتمبر، بس **من غير أي شبكة أمان**: محادثة
  // متعيّنة لمودريتور صباحي بتفضل مخفية عن شيفت المسا بالكامل مهما العميل بعت،
  // لأن مفيش سطر واحد كان بيكتب `needsCoverage` على `gateway_conversations`
  // (كان مكتوب صراحةً في ترويسة `reassign-orphaned.ts`). وده كان بالظبط
  // «لسه في رسايل مش ظاهرة لينا» من شيفت المسا: نص المحادثات النشطة بالليل
  // صاحبها من الصبح.
  //
  // بنقرا طاقم الشيفت **قبل** الترانزاكشن: النتيجة مكاشة في الذاكرة 60 ثانية
  // فدي مش قراءة لكل رسالة، والترانزاكشن بيفضل من غير أي انتظار خارجي جوّاه.
  //
  // ⚠️ فجوة معروفة: عميل بعت 15:55 وما بعتش تاني بيفضل غير ظاهر لشيفت المسا
  // لحد ما يبعت رسالة جديدة — القناة الرسمية عندها كرون بيعيد الحساب على حدود
  // الشيفت (`escalation-check`) والبوابة لسه مالهاش الفهرس المركّب اللي
  // الاستعلام ده محتاجه. أول رسالة من العميل بتصلّح الحالة لوحدها.
  const onShiftUids = await import('@/lib/shift-service')
    .then(m => m.getOnShiftModeratorSet())
    .then(r => r.uids)
    .catch(() => null);

  // Ad click → which ad (see ad-context.ts). The first ad stays on the conversation; a later click updates `lastAdContext`.
  const adContext = extractAdContext(p);
  let gate = OFF_GATE;
  try { gate = await (deps?.sanadGate ?? getSanadGatewayGate)(session); } catch { /* fail closed */ }
  // A STOP / erasure / Gmail withdrawal in a chat Sanad has touched needs durable work even with the gate off (its subject is revoked
  // at once, and only the engine's erasure turn rotates it and schedules the purge). HMAC only: no read.
  let inboundId: string | null = null;
  if (gate.routing !== 'off') inboundId = gatewayInboundId(session, p.id);
  else if (isErasureRequest(text) || searchObjection(text) || isStopRequest(text) || gmailDisconnectRequest(text)) {
    try { inboundId = gatewayInboundId(session, p.id); } catch { /* no pepper: suppression only, no work */ }
  }
  const workId = inboundId ? gatewayWorkId(inboundId) : null;
  const workRef = workId ? db.collection(SANAD_GATEWAY_WORK_COLLECTION).doc(workId) : null;
  const aliasRefs = gate.routing === 'live'
    ? [customerPhone ? gatewayAliasDocId(session, 'phone', customerPhone) : null,
      customerLid ? gatewayAliasDocId(session, 'lid', lidDigits(customerLid)!) : null]
      .filter((id): id is string => id !== null)
      .map(id => db.collection(SANAD_GATEWAY_ALIASES_COLLECTION).doc(id))
    : [];
  const result = await db.runTransaction(async (tx) => {
    // all reads before any writes (Firestore rule)
    const msgSnap = await tx.get(msgRef);
    const convSnap = await tx.get(convRef);
    if (msgSnap.exists) return { duplicate: true, owned: false, protected: false, control: null, hasWork: false } as const;
    const aliases = !convSnap.exists && gate.routing === 'live'
      ? await Promise.all(aliasRefs.map(ref => tx.get(ref))) : [];
    const kind = gatewayInboundKind(messageType, mediaMime);
    const field = !convSnap.exists ? decideNewConversationOwner({
      gate, aliasKnown: aliases.some(snap => snap.exists), adLead: adContext != null,
      firstKind: kind === 'text' || kind === 'pdf' || kind === 'image' ? kind : 'media',
      firstText: text, messageAtMs: tsMs, nowMs: now.toMillis(),
    }) : null;
    const existing = convSnap.data()?.sanad as GatewaySanadField | undefined;
    const owned = (existing ?? field)?.owner === 'sanad';
    const notice = existing?.searchNoticeAtMs;
    const erase = isErasureRequest(text) || (messageType === 'text' && notice != null
      && (existing?.lastStaffMessageAtMs ?? -1) < notice && withdrawSearch(text, notice, tsMs));
    // Still on the way to the offer: the engine asks once first, and its own commit writes the fence on the answer.
    const asksFirst = owned && gate.routing !== 'off' && isErasureRequest(text) && asksBeforeErasing(existing?.stage);
    const control: 'stop' | 'erasure' | 'gmail_disconnect' | null = convSnap.exists && existing?.protected === true && !asksFirst
      ? erase ? 'erasure' : isStopRequest(text) ? 'stop'
        : gmailDisconnectRequest(text) ? 'gmail_disconnect' : null : null;
    const replyTo = p.replyTo as { id?: unknown } | null | undefined;
    let quotedRef: string | undefined;
    if (owned && typeof replyTo?.id === 'string' && replyTo.id) {
      try { quotedRef = gatewayMessageRef(session, replyTo.id); } catch { /* no pepper: no Sanad work either */ }
    }
    const isPrivate = protectedConversation({ sanad: existing ?? field });
    const subjectId = isPrivate ? await recordProtectedInbound(db, tx, conversationId, session,
      { ...convSnap.data(), ...commonConv }, tsMs, now.toMillis(), control === 'gmail_disconnect') : null;
    // «كمّل» after «وقف» while the staff hold the chat: Sanad lifts the stop and leaves the chat with them.
    const back = !owned && existing?.protected === true && (existing.stopped === true || existing.stopInboundAtMs != null)
      && !gatewayErasureActive(existing) && messageType === 'text' && comesBack(text) === 'resume';
    // Ordinary work only while the gate is on; control work whenever this is a protected chat's control message.
    const writesWork = (control !== null || ((owned || back || waitsForPayment(existing, now.toMillis())) && gate.routing !== 'off')) && workRef !== null && inboundId !== null;
    const seq = writesWork ? (convSnap.data()?.sanadInputSeq ?? 0) + 1 : null;
    const salesStop = !owned && messageType === 'text' && isOptOutMessage(text);
    const controlPatch = control === 'stop'
      ? { optedOut: true, optedOutAt: now, campaignOptedOut: true, campaignOptedOutAt: now,
        sanad: { ...existing!, stopRequestedAtMs: now.toMillis(), stopInboundAtMs: Math.max(existing!.stopInboundAtMs ?? 0, existing!.lastStopAtMs ?? 0, tsMs) } }
      : control === 'erasure' ? { sanad: { ...existing!, erasureRequestedAtMs: now.toMillis(), erasureInboundAtMs: tsMs,
        ...(seq !== null ? { erasureInputSeq: seq } : {}) } } : {};
    const salesStopPatch = salesStop ? { campaignOptedOut: true, campaignOptedOutAt: now, campaignOptOutInboundAtMs: tsMs } : {};
    const stopPhone = control === 'stop' || salesStop ? normalizePhoneForConversationId(customerPhone ?? convSnap.data()?.clientPhone) : null;
    if (stopPhone) tx.set(db.collection('broadcast_optouts').doc(stopPhone), {
      id: stopPhone, phone: stopPhone, clientName: convSnap.data()?.clientName || null,
      optedOutAt: now, source: control === 'stop' ? 'sanad_stop' : 'gateway_campaign',
    }, { merge: true });
    if (control === 'erasure' && subjectId) tx.set(
      db.collection(SANAD_FILE_SUBJECTS_COLLECTION).doc(subjectId),
      { revoked: true, revokedAt: now.toDate(), reason: 'erasure' });
    // «ماتبعتوش ملفي لشركات» counts whoever holds the chat: the funnel does not read a chat that staff hold (#166).
    if (subjectId && !owned && messageType === 'text' && refusesSharing(text)) {
      const no: TalentOptOut = { out: true, subjectId, byUid: CUSTOMER_SAID_NO, atMs: tsMs };
      tx.set(db.collection(TALENT_OPTOUTS).doc(existing?.convId ?? conversationIdFor('gateway', conversationId)), no);
    }
    const savedMessage: Record<string, unknown> = { ...messageData, ...(adContext ? { adContext } : {}) };
    if (quotedRef) savedMessage.quotedRef = quotedRef;
    if (isPrivate) { savedMessage.privacy = 'sanad'; delete savedMessage.mediaPending;
      if (subjectId) savedMessage.sanadSubjectId = subjectId;
      if (isMediaMsg && !owned) savedMessage.sanadHandoffMedia = true;
      commonConv.lastMessage = SANAD_PRIVATE_PREVIEW;
    } else if (p.replyTo) {
      savedMessage.content = { ...content, ...extractGatewayQuote(p.replyTo, env.me) };
    }
    tx.set(msgRef, savedMessage);
    const inputSeq = seq === null ? {} : { sanadInputSeq: seq };
    if (seq !== null && workRef && inboundId) tx.set(workRef, { ...buildGatewayWorkItem({
      session, gatewayConversationId: conversationId, messageDocId: dedupKey, inboundId,
      atMs: tsMs, kind,
      control: erase ? 'erasure' : isStopRequest(text) ? 'stop'
        : gmailDisconnectRequest(text) ? 'gmail_disconnect' : null,
      ...(quotedRef ? { quotedRef } : {}),
    }, now.toMillis()), seq });
    const ad = adContext
      ? { lastAdContext: adContext, lastAdContextAt: now, ...(convSnap.data()?.adContext ? {} : { adContext, adContextAt: now }) }
      : {};
    if (!convSnap.exists) {
      tx.set(convRef, { ...commonConv, ...ad, ...salesStopPatch, ...inputSeq, ...(field ? { sanad: field } : {}), firstMessageAt: msgTimestamp, createdAt: now, unreadCount: 1, messageCount: 1 });
    } else {
      // نفس قاعدة القناة الرسمية بالحرف — نداء واحد مشترك عشان القناتين عمرهم
      // ما يختلفوا (`coverageOnInbound` في `ownership.ts`). `null` = ما تلمسش.
      const shouldCover = coverageOnInbound(convSnap.data() as OwnableConversation, onShiftUids);
      const coverage = shouldCover === null
        ? {}
        : { needsCoverage: shouldCover, coverageSince: shouldCover ? now : null };
      tx.set(
        convRef,
        { ...commonConv, ...coverage, ...ad, ...controlPatch, ...salesStopPatch, ...inputSeq, unreadCount: FieldValue.increment(1), messageCount: FieldValue.increment(1) },
        { merge: true },
      );
    }
    return { duplicate: false, owned, protected: (existing ?? field)?.protected === true, control, hasWork: writesWork } as const;
  });
  // With the gate off a duplicate reports no work id, so a redelivered sales STOP costs no extra read; the tick
  // resumes gate-off control work once Sanad runs again.
  if (result.duplicate) return { saved: true, duplicate: true, conversationId,
    ...(workId && gate.routing !== 'off' ? { sanadWorkId: workId } : {}) };

  const needsMedia = isMediaMsg;
  return {
    saved: true,
    duplicate: false,
    conversationId,
    brandId,
    channelNumberId: session,
    customerPhone,
    customerLid,
    messageDocId: dedupKey,
    providerMessageId: p.id,
    needsMedia,
    mediaUrl: p.media?.url ?? null,
    mediaMime,
    messageType,
    text,
    // A Sanad-owned conversation must be reported even while the gate is off (Sanad disabled or killed):
    // the route skips the public media path and the sales AI on `owned`, and the message is already tagged private.
    ...(gate.routing !== 'off' || result.owned || result.protected || result.control
      ? { sanad: { owned: result.owned, workId: result.hasWork ? workId : null, inboundId,
        protected: result.protected, control: result.control } } : {}),
  };
}

// Save an OUTBOUND message sent DIRECTLY FROM THE PHONE (fromMe=true) — live (message.any webhook) or
// during history sync. The customer is the RECIPIENT (p.to). Mirrors the inbound save (same dedup +
// atomic upsert) but direction=outbound, sentBy='phone', no unread bump, and a RECENCY GUARD so an
// out-of-order history import can't clobber the conversation's latest-message summary.
export async function saveGatewayPhoneOutbound(
  env: WahaWebhookEnvelope<WahaMessagePayload>,
): Promise<GatewaySaveResult> {
  const session = env.session;
  const p = env.payload;
  if (!session || !p) return { saved: false, reason: 'no_session_or_payload' };
  if (p.fromMe !== true) return { saved: false, reason: 'not_from_me' };
  if (p.isStatus === true) return { saved: false, reason: 'status' };
  if (!p.id) return { saved: false, reason: 'no_id' };
  if ((p.body || '').includes(HEALTHCHECK_MARKER)) return { saved: false, reason: 'healthcheck' };
  const rawTo = String(p.to || '');
  if (!rawTo || isNonCustomerJid(rawTo)) return { saved: false, reason: 'non_customer_jid' };

  const rawType = String(p.type || p._data?.type || p._data?.Type || '').toLowerCase();
  if (NOISE_TYPES.has(rawType)) return { saved: false, reason: `noise:${rawType}` };
  const messageType = TYPE_MAP[rawType];
  if (!messageType) return { saved: false, reason: `unknown_type:${rawType || 'empty'}` };

  const db = getAdminDb();
  const dedupKey = gatewayDedupKey(session, p.id);

  let brandId = env.metadata?.brandId || 'unknown';
  // Envelope label as the floor — see the inbound path above for why the stored doc can be bare.
  let channelNumberDisplay: string | null = env.metadata?.label || null;
  try {
    const sess = await db.collection('gateway_sessions').doc(session).get();
    if (sess.exists) {
      const sd = sess.data() as { brandId?: string; label?: string; phone?: string } | undefined;
      if (sd?.brandId) brandId = sd.brandId;
      channelNumberDisplay = sd?.label || sd?.phone || channelNumberDisplay;
    }
  } catch { /* best-effort */ }

  const customerPhone = isLidJid(rawTo)
    ? await resolveLidToPhone(session, rawTo)
    : normalizePhoneForConversationId(rawTo);
  // نفس قاعدة المسار الوارد: الرقم لو اتحلّ، وإلا الـlid. من غير ده كان رد
  // المودريتور من موبايله على عميل بلا رقم **ما يظهرش في المحادثة** — يبقى الفريق
  // شايف سؤال العميل ومش شايف الرد اللي اتبعتله.
  const customerLid = lidDigits(rawTo) ? String(rawTo) : null;
  if (!customerPhone && !customerLid) return { saved: false, reason: 'unresolved_to' }; // skip (not quarantined)

  let conversationId = customerPhone
    ? buildGatewayConversationId(session, customerPhone)
    : buildGatewayLidConversationId(session, customerLid as string);
  // ── اللحام: عميل بدأ على الـlid وبعدين WAHA كشف رقمه ────────────────────────
  // زي ما الخط الرسمي بيرجّع عميل «اسم المستخدم» لمحادثته القديمة (identity.ts):
  // لو الرقم اتعرف دلوقتي بس مفيش محادثة على مفتاح الرقم، ومحادثة الـlid بتاعته
  // موجودة، نكمّل عليها — تاريخه يفضل في مكان واحد، والرقم يتسجّل عليها
  // و`phonePending` يتشال. الفحص بيتعمل مرة واحدة لكل عميل (كاش في الذاكرة).
  let adoptedLidThread = false;
  if (customerPhone && customerLid && !knownPhoneThreads.has(conversationId)) {
    const lidThreadId = buildGatewayLidConversationId(session, customerLid);
    const [phoneSnap, lidSnap] = await Promise.all([
      db.collection('gateway_conversations').doc(conversationId).get(),
      db.collection('gateway_conversations').doc(lidThreadId).get(),
    ]);
    if (!phoneSnap.exists && lidSnap.exists) {
      conversationId = lidThreadId;
      adoptedLidThread = true;
    }
    rememberPhoneThread(conversationId);
  }
  const now = Timestamp.now();
  const tsMs = p.timestamp ? p.timestamp * 1000 : Date.now();
  const msgTimestamp = Timestamp.fromMillis(tsMs);
  const text = p.body || '';
  const mediaMime = p.media?.mimetype || null;
  const fileName = p.media?.filename || undefined;
  const isMediaMsg = messageType !== 'text' && Boolean(p.hasMedia);

  const content: Record<string, unknown> = {};
  if (messageType === 'text') content.text = text;
  else {
    if (text) content.caption = text;
    if (mediaMime) content.mimeType = mediaMime;
    if (fileName) content.fileName = fileName;
  }

  const messageData = stripUndef({
    id: dedupKey,
    conversationId,
    from: session,
    to: customerPhone ?? customerLid,
    direction: 'outbound',
    type: messageType,
    content,
    status: 'sent',
    timestamp: msgTimestamp,
    createdAt: now,
    updatedAt: FieldValue.serverTimestamp(),
    sentBy: 'phone',            // sent directly from the phone, not a dashboard moderator
    sentByName: 'من التليفون',
    transport: 'gateway',
    brandId,
    channelNumberId: session,
    channelNumberDisplay,
    providerMessageId: p.id,
    dedupKey,
    mediaPending: isMediaMsg || undefined,
  });

  const msgRef = db.collection('gateway_messages').doc(dedupKey);
  const convRef = db.collection('gateway_conversations').doc(conversationId);
  const preview = messageType === 'text' ? text.slice(0, 120) : `[${messageType}]`;
  const summary = stripUndef({
    lastMessage: preview,
    lastMessageAt: msgTimestamp,
    lastMessageDirection: 'outbound',
    status: 'active',
    updatedAt: now,
    isInServiceWindow: true,
    unreadCount: 0, // our own reply — nothing unread
  });
  const identity = stripUndef({
    id: conversationId,
    // ⚠️ `identity` بيتدمج على **كل** رسالة صادرة. لو الرقم مش متاح كان هيكتب
    // النص `"+null"` في خانة الرقم على طول المحادثة — أسوأ من إنه فاضي، لأنه
    // بيبان كأنه رقم حقيقي في الواجهة وفي البحث.
    clientPhone: customerPhone ? `+${customerPhone}` : null,
    clientLid: customerLid ?? undefined,
    phonePending: customerPhone ? (adoptedLidThread ? FieldValue.delete() : undefined) : true,
    transport: 'gateway',
    brandId,
    channelNumberId: session,
    channelNumberDisplay,
  });
  const result = await db.runTransaction(async (tx) => {
    const msgSnap = await tx.get(msgRef);
    const convSnap = await tx.get(convRef);
    if (msgSnap.exists) return { duplicate: true, owned: false, protected: false };
    const existing = convSnap.data()?.sanad as GatewaySanadField | undefined;
    const owned = existing?.owner === 'sanad';
    const echo = !!existing && isSanadEcho(existing, text, tsMs);
    const savedMessage: Record<string, unknown> = { ...messageData };
    const isPrivate = protectedConversation(convSnap.data());
    if (isPrivate) {
      summary.lastMessage = SANAD_PRIVATE_PREVIEW;
      if (isMediaMsg && !owned && !echo) {
        const id = existing?.convId ?? conversationIdFor('gateway', conversationId);
        const subject = (await tx.get(db.collection('sanad_conversations').doc(id))).data()?.subjectId;
        if (subject) Object.assign(savedMessage, { sanadHandoffMedia: true, sanadSubjectId: subject });
      }
      savedMessage.privacy = 'sanad';
      delete savedMessage.mediaPending;
      if (echo) Object.assign(savedMessage, { sentBy: 'sanad-system', sentByName: 'سند', automated: true });
    } else if (p.replyTo) {
      savedMessage.content = { ...content, ...extractGatewayQuote(p.replyTo, env.me) };
    }
    tx.set(msgRef, savedMessage);
    if (!convSnap.exists) {
      tx.set(convRef, { ...identity, ...summary, clientName: customerPhone || 'عميل واتساب (بلا رقم)', firstMessageAt: msgTimestamp, createdAt: now, messageCount: 1 });
    } else {
      // Recency guard: only refresh the last-message summary if THIS is the newest message so far
      // (an out-of-order history import must not overwrite a newer live message).
      const existingLastMs = (convSnap.data()?.lastMessageAt as Timestamp | undefined)?.toMillis?.() || 0;
      const isNewest = tsMs >= existingLastMs;
      // حد رد من التليفون نفسه = العميل اتردّ عليه، فانتظار التغطية خلص.
      // `coveredBy` ما بتتلمسش: مفيش uid هنا نسجّله، والرد من التليفون مش
      // بيدّي حد صلاحية رؤية جديدة. مربوطة بـ`isNewest` عشان استيراد أرشيف
      // قديم ما يقفلش انتظار قايم دلوقتي.
      const coverage = isNewest ? { needsCoverage: false, coverageSince: null } : {};
      // A human answering from the phone ends an AI hand-off just like a dashboard reply. The minute of grace keeps
      // the echo of the AI's own hand-off line (when WAHA gave it no id to dedupe on) from clearing it.
      const escalatedAtMs = (convSnap.data()?.escalatedAt as Timestamp | undefined)?.toMillis?.() || 0;
      const resolve = isNewest && convSnap.data()?.escalated === true && tsMs - escalatedAtMs > 60_000
        ? { escalated: false, escalationResolvedAt: now } : {};
      // A staff message on an already-human Sanad thread only records the staff activity
      // (it blocks the system auto-return); reason and seq stay as the handoff set them.
      const sanad = !existing || echo ? {}
        : owned ? { sanad: flipToHuman(existing, { reason: 'human_reply', decidedBy: 'phone', nowMs: now.toMillis() }) }
        : existing.protected ? { sanad: { ...existing, lastStaffMessageAtMs: now.toMillis() } } : {};
      tx.set(convRef, { ...identity, ...(isNewest ? summary : {}), ...coverage, ...resolve, ...sanad, messageCount: FieldValue.increment(1) }, { merge: true });
    }
    return { duplicate: false, owned, protected: isPrivate };
  });
  if (result.duplicate) return { saved: true, duplicate: true, conversationId };

  return {
    saved: true, duplicate: false, conversationId, brandId, channelNumberId: session,
    customerPhone, messageDocId: dedupKey, providerMessageId: p.id,
    needsMedia: isMediaMsg && !result.owned, mediaUrl: p.media?.url ?? null, mediaMime, messageType, text,
    ...(result.protected ? { sanad: { owned: result.owned, workId: null, inboundId: null, protected: true, control: null } } : {}),
  };
}

// History sync (Phase-6): persist ONE historical message (either direction), deduped, with a LIGHT,
// recency-guarded conversation upsert that NEVER inflates unreadCount (backfilled history was already
// seen) and extends firstMessageAt backwards. Safe to run interleaved with the live path.
export async function saveHistoricalGatewayMessage(
  env: WahaWebhookEnvelope<WahaMessagePayload>,
  ctx?: { brandId: string; channelNumberDisplay: string | null }, // pass to skip a per-message session read
): Promise<'saved' | 'duplicate' | 'skipped'> {
  const session = env.session;
  const p = env.payload;
  if (!session || !p || !p.id || p.isStatus === true) return 'skipped';
  const outbound = p.fromMe === true;
  const rawParty = String((outbound ? p.to : p.from) || '');
  if (!rawParty || isNonCustomerJid(rawParty)) return 'skipped';
  const rawType = String(p.type || p._data?.type || p._data?.Type || '').toLowerCase();
  if (NOISE_TYPES.has(rawType)) return 'skipped';
  const messageType = TYPE_MAP[rawType];
  if (!messageType) return 'skipped';

  const db = getAdminDb();
  const dedupKey = gatewayDedupKey(session, p.id);
  if ((await db.collection('gateway_messages').doc(dedupKey).get()).exists) return 'duplicate'; // cheap pre-check

  let brandId = ctx?.brandId || env.metadata?.brandId || 'unknown';
  let channelNumberDisplay: string | null = ctx?.channelNumberDisplay ?? env.metadata?.label ?? null;
  if (!ctx) {
    try {
      const sess = await db.collection('gateway_sessions').doc(session).get();
      if (sess.exists) {
        const sd = sess.data() as { brandId?: string; label?: string; phone?: string } | undefined;
        if (sd?.brandId) brandId = sd.brandId;
        channelNumberDisplay = sd?.label || sd?.phone || channelNumberDisplay;
      }
    } catch { /* best-effort */ }
  }

  const customerPhone = isLidJid(rawParty) ? await resolveLidToPhone(session, rawParty) : normalizePhoneForConversationId(rawParty);
  if (!customerPhone) return 'skipped';

  const conversationId = buildGatewayConversationId(session, customerPhone);
  const now = Timestamp.now();
  const tsMs = p.timestamp ? p.timestamp * 1000 : Date.now();
  const msgTimestamp = Timestamp.fromMillis(tsMs);
  const text = p.body || '';
  const mediaMime = p.media?.mimetype || null;
  const fileName = p.media?.filename || undefined;
  const isMediaMsg = messageType !== 'text' && Boolean(p.hasMedia);
  const senderName = (p._data?.notifyName as string | undefined) || undefined;

  const content: Record<string, unknown> = {};
  if (messageType === 'text') content.text = text;
  else { if (text) content.caption = text; if (mediaMime) content.mimeType = mediaMime; if (fileName) content.fileName = fileName; }

  const messageData = stripUndef({
    id: dedupKey,
    conversationId,
    from: outbound ? session : customerPhone,
    to: outbound ? customerPhone : session,
    direction: outbound ? 'outbound' : 'inbound',
    type: messageType,
    content,
    status: outbound ? 'sent' : 'delivered',
    timestamp: msgTimestamp,
    createdAt: now,
    ...(outbound ? { sentBy: 'phone', sentByName: 'من التليفون' } : {}),
    metadata: (!outbound && senderName) ? { profileName: senderName } : {},
    transport: 'gateway',
    brandId,
    channelNumberId: session,
    channelNumberDisplay,
    providerMessageId: p.id,
    dedupKey,
    mediaPending: isMediaMsg || undefined,
    historical: true,
    updatedAt: FieldValue.serverTimestamp(),
  });

  const msgRef = db.collection('gateway_messages').doc(dedupKey);
  const convRef = db.collection('gateway_conversations').doc(conversationId);
  const preview = messageType === 'text' ? text.slice(0, 120) : `[${messageType}]`;
  const identity = stripUndef({ id: conversationId, clientPhone: `+${customerPhone}`, transport: 'gateway', brandId, channelNumberId: session, channelNumberDisplay });
  const summary = stripUndef({ lastMessage: preview, lastMessageAt: msgTimestamp, lastMessageDirection: outbound ? 'outbound' : 'inbound', status: 'active', updatedAt: now });

  return db.runTransaction(async (tx) => {
    const mSnap = await tx.get(msgRef);
    if (mSnap.exists) return 'duplicate' as const;
    const cSnap = await tx.get(convRef);
    const savedMessage: Record<string, unknown> = { ...messageData };
    const protectionStart = cSnap.data()?.sanad?.protectionStartedAtMs;
    if (protectedConversation(cSnap.data()) && typeof protectionStart === 'number' && tsMs >= protectionStart) {
      savedMessage.privacy = 'sanad'; delete savedMessage.mediaPending;
      if (!outbound) {
        const subject = await recordProtectedInbound(db, tx, conversationId, session, { ...cSnap.data(), ...identity }, tsMs, now.toMillis());
        if (subject) savedMessage.sanadSubjectId = subject;
      }
    } else if (p.replyTo) {
      savedMessage.content = { ...content, ...extractGatewayQuote(p.replyTo, env.me) };
    }
    tx.set(msgRef, savedMessage);
    if (!cSnap.exists) {
      tx.set(convRef, { ...identity, ...summary, clientName: senderName || customerPhone, firstMessageAt: msgTimestamp, createdAt: now, unreadCount: 0, messageCount: 1 });
    } else {
      const c = cSnap.data() || {};
      const lastMs = (c.lastMessageAt as Timestamp | undefined)?.toMillis?.() || 0;
      const firstMs = (c.firstMessageAt as Timestamp | undefined)?.toMillis?.() ?? Infinity;
      const patch: Record<string, unknown> = { ...identity, messageCount: FieldValue.increment(1) };
      if (tsMs >= lastMs) Object.assign(patch, summary, protectedConversation(cSnap.data()) ? { lastMessage: SANAD_PRIVATE_PREVIEW } : {});        // newest so far → refresh the summary
      if (tsMs < firstMs) patch.firstMessageAt = msgTimestamp;   // older than the known start → extend it
      tx.set(convRef, patch, { merge: true });
    }
    return 'saved' as const;
  });
}

export interface GatewayOutboundQuote {
  replyToMessageId: string;
  replyToPreview?: string;
  replyToDirection?: 'inbound' | 'outbound';
}

/** Save a moderator/AI OUTBOUND gateway message (Phase 2 send). Writes gateway_messages +
 *  updates the conversation (lastMessage/at/direction, resets unreadCount, ++messageCount). */
export async function saveGatewayOutboundMessage(opts: {
  session: string;
  brandId: string;
  channelNumberDisplay?: string | null;
  /** رقم العميل، أو `null` لو المحادثة على عنوان lid (WAHA مش كاشف الرقم). */
  customerPhone: string | null;
  /** عنوان الـlid الكامل — بيتستخدم كعنوان الإرسال والتخزين لما مفيش رقم. */
  customerLid?: string | null;
  conversationId: string;
  text: string;
  providerMessageId: string;
  quote?: GatewayOutboundQuote;
  sentBy: string;
  sentByName?: string;
  automated?: boolean;
  privacy?: 'sanad';
  sanadFileId?: string;
  sanadHandoffMedia?: boolean;
  sanadDryRun?: boolean;
  // media send (optional): when set, the message is stored as that type with the R2 url + caption.
  mediaType?: 'image' | 'video' | 'audio' | 'document';
  mediaUrl?: string;
  caption?: string;
  fileName?: string;
  mimeType?: string;
}, deps?: {
  db: ReturnType<typeof getAdminDb>;
  assignConversation: typeof assignConversation;
  supersedeGatewaySuggestions: typeof supersedeGatewaySuggestions;
}): Promise<void> {
  const db = deps?.db || getAdminDb();
  const now = Timestamp.now();
  // WAHA can return a null/odd id (see sendWahaText) → fall back to a UNIQUE local id. `local_<ms>`
  // alone collides when two null-id sends on the same session land in the same millisecond, and the
  // outbound tx.set(msgRef) below is a blind overwrite (no exists-guard) → one delivered message would
  // vanish from the mirror. randomUUID makes the dedupKey collision-free. (Phase-4 trace.)
  const pmid = opts.providerMessageId || `local_${now.toMillis()}_${randomUUID().slice(0, 8)}`;
  const dedupKey = gatewayDedupKey(opts.session, pmid);
  const msgRef = db.collection('gateway_messages').doc(dedupKey);
  const convRef = db.collection('gateway_conversations').doc(opts.conversationId);
  const isMedia = Boolean(opts.mediaType && (opts.mediaUrl || opts.sanadFileId));
  const content = isMedia
    ? stripUndef({
        mediaUrl: opts.mediaUrl,
        storedMediaUrl: opts.mediaUrl, // same field the chat panel reads for inbound gateway media
        caption: opts.caption || undefined,
        mimeType: opts.mimeType || undefined,
        fileName: opts.fileName || undefined,
      })
    : { text: opts.text };
  const preview = isMedia ? (opts.caption?.slice(0, 120) || `[${opts.mediaType}]`) : opts.text.slice(0, 120);
  const messageData = stripUndef({
    id: dedupKey,
    conversationId: opts.conversationId,
    from: opts.session,
    to: opts.customerPhone ?? opts.customerLid,
    direction: 'outbound',
    type: isMedia ? opts.mediaType : 'text',
    content,
    status: 'sent',
    timestamp: now,
    createdAt: now,
    updatedAt: FieldValue.serverTimestamp(),
    sentBy: opts.sentBy,
    automated: opts.automated === true || opts.sentBy === 'AI' || opts.sentBy.startsWith('ai-') || opts.sentBy.endsWith('-system'),
    sentByName: opts.sentByName,
    privacy: opts.privacy,
    sanadFileId: opts.sanadFileId,
    sanadHandoffMedia: opts.sanadHandoffMedia,
    sanadDryRun: opts.sanadDryRun,
    transport: 'gateway',
    brandId: opts.brandId,
    channelNumberId: opts.session,
    channelNumberDisplay: opts.channelNumberDisplay ?? null,
    providerMessageId: pmid,
    dedupKey,
  });
  const humanSender = isHumanSender(opts.sentBy, messageData.automated);
  await db.runTransaction(async (tx) => {
    const convSnap = await tx.get(convRef);
    // An AI reply always starts with an existing conversation. Never revive one deleted during delivery.
    if (!convSnap.exists && opts.sentBy === 'ai-gateway') throw new Error('conversation_missing');
    const isPrivate = protectedConversation(convSnap.data());
    const common = {
      lastMessage: isPrivate ? SANAD_PRIVATE_PREVIEW : preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      updatedAt: now,
      unreadCount: 0,
      status: 'active',
    };
    if (convSnap.exists) {
      // ── استلام الملكية بالرد (سبتمبر 2026) ────────────────────────────────
      // البوابة بقى عليها حصرية زي القناة الرسمية، فمحادثة **بلا صاحب** بتفضل
      // ظاهرة للكل لحد ما حد يرد. أول رد بشري بياخدها، وساعتها بتختفي من عند
      // الباقيين — نفس قاعدة `saveOutboundMessage` بالحرف عشان القناتين ما
      // يختلفوش. محادثة ليها صاحب بالفعل ما بتتلمسش: الملكية عمرها ما تتنقل
      // في السر.
      const takeover = !convSnap.data()?.assignedModerator && humanSender
        ? { assignedModerator: opts.sentBy, assignedModeratorName: opts.sentByName ?? null }
        : {};
      // ── إنهاء التغطية بالرد (نفس `saveOutboundMessage` بالحرف) ──────────────
      // الرد البشري بينهي الانتظار، بس **لازم** اللي رد يفضل شايف المحادثة:
      // من غير `coveredBy` المودريتور اللي بيغطّي بيفقد المحادثة في نفس اللحظة
      // اللي بيرد فيها — يبعت رسالة لعميل وما يقدرش يشوف رده. دي شكوى متسجّلة
      // على القناة الرسمية واتصلّحت هناك؛ البوابة كانت لسه من غيرها.
      // الـAI والأوتوميشن مش رد (`isHumanSender`) فعمرهم ما يقفلوا الانتظار.
      const owner = convSnap.data()?.assignedModerator as string | undefined;
      const coverage = humanSender
        ? {
          needsCoverage: false,
          coverageSince: null,
          ...(owner && owner !== 'AI' && owner !== opts.sentBy
            ? { coveredBy: FieldValue.arrayUnion(opts.sentBy) }   // غريب اتدخّل → يفضل شايفها
            : owner === opts.sentBy
              ? { coveredBy: [] }                                  // صاحبها رجع → التغطية انتهت
              : {}),
        }
        : {};
      // أول رد بشري (أكتوبر 2026) — نفس الحقل اللي الخط الرسمي بيكتبه (messages.ts).
      const firstReply = humanSender && !convSnap.data()?.firstModeratorReplyAt
        ? { firstModeratorReplyAt: now }
        : {};
      const patch = stripUndef({ ...common, ...coverage, ...firstReply, ...(humanSender && convSnap.data()?.escalated === true ? { escalated: false, escalationResolvedAt: now } : {}), messageCount: FieldValue.increment(1) });
      let ownershipFields = {};
      if (takeover.assignedModerator) {
        const result = await (deps?.assignConversation || assignConversation)(db, {
          collection: 'gateway_conversations', conversationId: opts.conversationId,
          to: opts.sentBy, name: opts.sentByName ?? null, reason: 'manual', by: opts.sentBy,
          transaction: tx, guard: c => !c.assignedModerator,
        });
        if (result.changed) ownershipFields = result.ownershipFields || {};
      }
      // Message facts always persist, independently of ownership takeover.
      const existing = convSnap.data()?.sanad as GatewaySanadField | undefined;
      const sanad = !humanSender || !existing ? {}
        : existing.owner === 'sanad' ? { sanad: flipToHuman(existing, { reason: 'human_reply', decidedBy: opts.sentBy, nowMs: now.toMillis() }) }
        : existing.protected ? { sanad: { ...existing, lastStaffMessageAtMs: now.toMillis() } } : {};
      tx.set(convRef, { ...patch, ...ownershipFields, ...sanad }, { merge: true });
    } else {
      let ownershipFields = {};
      if (humanSender) {
        const result = await (deps?.assignConversation || assignConversation)(db, {
          collection: 'gateway_conversations', conversationId: opts.conversationId,
          to: opts.sentBy, name: opts.sentByName ?? null, brand: opts.brandId,
          reason: 'manual', by: opts.sentBy, transaction: tx, createIfMissing: true,
        });
        if (result.changed) ownershipFields = result.ownershipFields || {};
      }
      tx.set(convRef, stripUndef({
        ...common,
        ...ownershipFields,
        id: opts.conversationId,
        clientPhone: opts.customerPhone ? `+${opts.customerPhone}` : null,
        clientLid: opts.customerLid ?? undefined,
        phonePending: opts.customerPhone ? undefined : true,
        transport: 'gateway',
        brandId: opts.brandId,
        channelNumberId: opts.session,
        channelNumberDisplay: opts.channelNumberDisplay ?? null,
        firstMessageAt: now,
        createdAt: now,
        messageCount: 1,
      }), { merge: true });
    }
    const savedMessage = { ...messageData };
    if (isPrivate) savedMessage.privacy = 'sanad';
    else if (!opts.privacy && !isMedia && opts.quote) {
      savedMessage.content = { ...content, ...opts.quote };
    }
    tx.set(msgRef, savedMessage);
  });

  // Operator has replied → clear any pending AI draft so a stale suggestion can't cause a double-reply.
  await (deps?.supersedeGatewaySuggestions || supersedeGatewaySuggestions)(opts.conversationId);
}

/** Persist the R2 media url once downloaded (called from after()). Writes content.mediaUrl —
 *  the same field the chat panel reads (matches the official pipeline's uploadInboundMedia). */
/** Per-brand auto-distribution for gateway conversations (Phase-6). Assigns the conversation to a
 *  moderator ALLOWED on its brand, once (skips if already assigned — no reshuffle per message).
 *  Gateway has no AI auto-owner (it's co-pilot), so an AI round-robin slot is skipped. */
export async function assignGatewayConversation(conversationId: string, brandId: string): Promise<void> {
  try {
    const { getDistributionSettings } = await import('../whatsapp/settings');
    if (!(await getDistributionSettings()).distributionEnabled) return;
    await (async () => {
      const assignmentDb = getAdminDb();
      const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: 'gateway_conversations', conversationId, to: 'AUTO', brand: brandId, reason: 'new_conversation', guard: c => !c.assignedModerator };
      assignmentParams.roster = await (await import('@/lib/whatsapp/assign')).readAssignmentRoster(assignmentDb, assignmentParams.brand!, Date.now());
      return assignmentDb.runTransaction(async tx => {
        const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
        const currentSnap = await tx.get(assignmentRef);
        const callerPatch: Record<string, unknown> = { needsCoverage: false, coverageSince: null, coveredBy: [], updatedAt: Timestamp.now() };
        const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
        const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
        if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
        return result;
      });
    })();
  } catch (e) {
    console.error('[gateway] assignGatewayConversation failed', gatewayLogRef(conversationId), safeErrorDetail(e));
  }
}

export async function updateGatewayMessageMedia(messageDocId: string, r2Url: string): Promise<void> {
  try {
    await getAdminDb()
      .collection('gateway_messages')
      .doc(messageDocId)
      .update({ 'content.mediaUrl': r2Url, 'content.storedMediaUrl': r2Url, mediaPending: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() });
  } catch (e) {
    console.error('[gateway] updateGatewayMessageMedia failed', gatewayLogRef(messageDocId), safeErrorDetail(e));
  }
}

function stripUndef<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}

function safeJson(v: unknown): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  } catch {
    return {};
  }
}
