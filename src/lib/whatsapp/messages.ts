import { assignConversation } from './assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { getDb, normalizePhone, stripPlus, Timestamp, FieldValue, type MessageContent } from './db';
import { getMessagePreview, mimeToExtension, stripUndefined, parseMessageContent } from './message-helpers';
import { findClientByPhone } from './conversations';
import { isLocked, isHumanSender, coverageOnInbound, BUYER_COVERAGE_GRACE_MS, type OwnableConversation } from './ownership';
import { relayInboundToOwner } from './owner-relay';
import { extractQuotedAmounts, quoteUpdate } from './quote-detect';
import { resolveInboundIdentity, officialSendAddress, isBsuid, type InboundIdentity, type OfficialAddressable } from './identity';
import { officialLine, type OfficialLineId } from './official-line';
import type { WhatsAppMessageType, WhatsAppMessageStatus } from '../types';
import { isAutomatedEvidence } from '../quality/conversation-evidence';

/** What the webhook needs after a save: where the thread lives and how to answer it. */
export interface InboundSaveResult {
  conversationId: string;
  /** Phone digits or BSUID — pass straight to the send helpers. */
  address: string;
  /** null when Meta withheld the number (username-only customer). */
  phone: string | null;
  userId: string | null;
}

/**
 * Resolve which conversation an inbound belongs to.
 *
 * Phone first — every existing thread is keyed by it and it keeps working as a
 * send target even after the customer hides it behind a username. When Meta
 * sends only a BSUID, look for the thread that already carries that id (a known
 * customer who just adopted a username) so the history stays in one place —
 * the seam the gateway's `@lid` threads still lack. Only a genuinely new
 * username-only customer gets a BSUID-keyed conversation.
 */
async function resolveConversationForInbound(
  db: FirebaseFirestore.Firestore,
  collection: string,
  id: InboundIdentity,
): Promise<{ conversationId: string; address: string } | null> {
  if (id.phone) return { conversationId: id.phone, address: id.phone };
  if (!id.userId) return null;
  const byUser = await db.collection(collection).where('clientUserId', '==', id.userId).limit(1).get();
  if (!byUser.empty) {
    const d = byUser.docs[0];
    return { conversationId: d.id, address: officialSendAddress({ id: d.id, ...(d.data() as OfficialAddressable) }) || id.userId };
  }
  return { conversationId: id.userId, address: id.userId };
}

/**
 * A customer who changes their phone gets a NEW business-scoped user ID; Meta announces it
 * with a system message (docs: business-scoped-user-ids). Re-key every thread that carried
 * the old id so the next inbound (which arrives with the new id only) still lands on their
 * history. Returns true when `value` WAS that system message — not a customer message, so
 * the caller must not save it or run the AI on it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function rekeyChangedUserId(value: any, lineId: OfficialLineId = 'cveeez'): Promise<boolean> {
  const sysMsg = value?.messages?.[0];
  if (sysMsg?.type !== 'system' || sysMsg.system?.type !== 'user_changed_user_id') return false;
  const newId = String(sysMsg.system.user_id || '');
  const oldId = String(sysMsg.from_user_id || value.contacts?.[0]?.user_id || '');
  if (newId && oldId && newId !== oldId) {
    try {
      const hits = await getDb().collection(officialLine(lineId).conversations).where('clientUserId', '==', oldId).limit(5).get();
      for (const d of hits.docs) {
        await d.ref.update({ clientUserId: newId, previousUserIds: FieldValue.arrayUnion(oldId) });
      }
      console.log(`[rekey] ${lineId} user_changed_user_id: ${hits.size} thread(s) re-keyed ${oldId} → ${newId}`);
    } catch (e) {
      console.error('[rekey] user_changed_user_id re-key failed:', e);
    }
  }
  return true;
}

// Returns the resolved thread if a NEW inbound message was saved, null if it was a no-op/duplicate
// (already stored). Callers use the duplicate signal to skip AI processing — Meta redelivers the
// SAME wamid when it doesn't get our 200 in time, and the AI send path is not otherwise idempotent.
// `lineId`: which official number received it. Both numbers share every rule below
// (coverage, ownership, owner relay); only the collections differ — see official-line.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function saveInboundMessage(webhookData: any, lineId: OfficialLineId = 'cveeez'): Promise<InboundSaveResult | null> {
  const db = getDb();
  const line = officialLine(lineId);
  const entry = webhookData.entry?.[0];
  const change = entry?.changes?.[0];
  const value = change?.value;

  if (!value?.messages?.length) return null;

  const msg = value.messages[0];
  const contact = value.contacts?.[0];
  const metadata = value.metadata;

  // Extract referral (Click-to-WhatsApp ad tracking)
  const referral = msg.referral || value.referral || null;

  const messageId = msg.id;
  if (!messageId) return null;

  // Idempotency: check if message already exists (Meta redelivery → same wamid)
  const msgRef = db.collection(line.messages).doc(messageId);
  const existing = await msgRef.get();
  if (existing.exists) return null;

  const { type, content } = parseMessageContent(msg);

  const to = metadata?.display_phone_number || line.phoneNumberId();
  const identity = resolveInboundIdentity(value);
  const { profileName } = identity;
  // A `messages[]` entry with neither a phone (`wa_id`/`from`) nor a BSUID
  // (`user_id`/`from_user_id`) has no customer to attribute it to. It used to
  // reach stripPlus(undefined) → TypeError → the webhook answered 500 → Meta
  // redelivered the same event for hours. Nothing is lost by skipping it; the
  // warn keeps the raw shape so a new payload variant can be identified.
  const resolved = await resolveConversationForInbound(db, line.conversations, identity);
  if (!resolved) {
    console.warn('[saveInboundMessage] inbound entry without a sender — skipped', {
      id: messageId, type: msg.type, keys: Object.keys(msg), hasContacts: !!value.contacts?.length,
    });
    return null;
  }
  let { conversationId } = resolved;
  const { address } = resolved;
  const from = identity.phone || identity.userId!;
  const waId = from;

  const now = Timestamp.now();
  const msgTimestamp = msg.timestamp
    ? Timestamp.fromMillis(parseInt(msg.timestamp) * 1000)
    : now;
  // Base the 24h service window on Meta's message timestamp (when present) so the
  // stored expiry aligns with Meta's actual window instead of webhook-processing
  // time — eliminates drift from webhook delivery latency.
  const windowBaseMs = msg.timestamp ? parseInt(msg.timestamp) * 1000 : Date.now();

  const messageData = {
    conversationId,
    from: normalizePhone(from),
    to: normalizePhone(to),
    direction: 'inbound' as const,
    type,
    content,
    status: 'delivered' as const,
    timestamp: msgTimestamp,
    metadata: {
      profileName,
      phoneNumberId: metadata?.phone_number_id,
      waId,
      ...(identity.userId ? { userId: identity.userId } : {}),
      ...(identity.username ? { username: identity.username } : {}),
    },
    createdAt: now,
    updatedAt: FieldValue.serverTimestamp(),
  };

  let convRef = db.collection(line.conversations).doc(conversationId);
  let convSnap = await convRef.get();
  // The other half of the seam: this customer first wrote as username-only (a
  // BSUID-keyed thread) and Meta now discloses the phone. Keep them on the
  // thread that has their history instead of opening a second one — the
  // `phonePending` split the gateway's lid threads still suffer from. Costs one
  // query, only for a phone we have never seen before.
  if (!convSnap.exists && identity.phone && identity.userId) {
    const byUser = await db.collection(line.conversations).where('clientUserId', '==', identity.userId).limit(1).get();
    if (!byUser.empty) {
      convSnap = byUser.docs[0];
      convRef = convSnap.ref;
      conversationId = convSnap.id;
      messageData.conversationId = conversationId;
    }
  }

  await msgRef.set(messageData);

  const preview = getMessagePreview(type, content);

  // CTWA detection: opens a 72h Free Entry Point (FEP) window where all messages
  // (text + templates) are free. Independent of the standard 24h service window —
  // resets on every CTWA-originated inbound message.
  const isCtwa = !!referral?.ctwa_clid;
  const fepExpiry = isCtwa ? Timestamp.fromMillis(Date.now() + 72 * 60 * 60 * 1000) : null;

  if (convSnap.exists) {
    const convUpdate: Record<string, unknown> = {
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: FieldValue.increment(1),
      messageCount: FieldValue.increment(1),
      isInServiceWindow: true,
      serviceWindowExpiresAt: Timestamp.fromMillis(windowBaseMs + 24 * 60 * 60 * 1000),
      status: 'active',
      updatedAt: now,
    };
    if (isCtwa && fepExpiry) {
      convUpdate.fepExpiresAt = fepExpiry;
      convUpdate.entryPoint = 'ctwa';
      convUpdate.ctwaClid = referral.ctwa_clid;
    }

    const prevConv = convSnap.data() || {};

    // Remember the customer's BSUID / username on the thread as soon as Meta
    // shows them: that is what lets `resolveConversationForInbound` keep this
    // customer here if the phone later disappears behind a username. A phone
    // learned on a BSUID-keyed thread is recorded too (`phonePending` clears).
    if (identity.userId && prevConv.clientUserId !== identity.userId) convUpdate.clientUserId = identity.userId;
    if (identity.username && prevConv.clientUsername !== identity.username) convUpdate.clientUsername = identity.username;
    if (identity.phone && !prevConv.clientPhone) {
      convUpdate.clientPhone = normalizePhone(identity.phone);
      convUpdate.phonePending = FieldValue.delete();
    }

    // SHIFT COVERAGE: a customer who already belongs to a moderator can come back at
    // any hour — e.g. a buyer asking to collect their CV in the evening when the
    // moderator who sold it works mornings. Ownership (and therefore the sale credit)
    // must NOT move, but the message still has to reach whoever is on duty now, or the
    // customer waits until the owner's next shift. This flag is what the on-shift
    // moderators' second listener watches; it is cleared as soon as anyone replies.
    const ownerUid = prevConv.assignedModerator as string | undefined;
    if (!ownerUid) {
      // Nobody owns it. This happens when distribution PARKED the conversation
      // (a morning/evening shift with an empty roster). The only other way a
      // moderator would see it is the 30-doc "newest unassigned" tail, and at ~94
      // new conversations a day that window churns within the hour — after which
      // the customer is invisible to every moderator. Flagging it keeps it in the
      // coverage queue until somebody actually answers.
      convUpdate.needsCoverage = true;
      convUpdate.coverageSince = now;
    } else if (isLocked(prevConv as OwnableConversation)) {
      // ── محادثة مقفولة على مشتري (سياسة المالك، أغسطس 2026) ─────────────────
      // العميل ده اشترى من المودريتور ده، فالمحادثة **ملكه** مهما كان الوقت:
      // البيع والعمولة والتقارير بتفضل باسمه، و`ownerModerator` ما بيتغيّرش.
      //
      // لكن الحصرية المطلقة كانت معناها إن مشتري بيبعت 9 بالليل يستنى للصبح —
      // وده عكس «رحلة سهلة وسلسة». الحل الوسط: بنسيبها حصرية أول نص ساعة
      // (`BUYER_COVERAGE_GRACE_MS`) وخلالها بتتبعت لواتساب صاحبها؛ بعدها بتتفتح
      // **للرد** لكل اللي على الشيفت — تغطية مش نقل ملكية.
      //
      // العدّاد بيبدأ من **أول رسالة مش مردود عليها**، مش من كل رسالة: عميل بيبعت
      // 5 رسايل ورا بعض كان هيصفّر المهلة كل مرة ويفضل مستني للأبد.
      const coverageSinceMs = (prevConv.coverageSince as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
      const waitingMs = coverageSinceMs > 0 ? now.toMillis() - coverageSinceMs : 0;
      if (coverageSinceMs === 0) {
        // أول رسالة في موجة الانتظار دي — نبدأ العدّاد وهي لسه حصرية.
        convUpdate.needsCoverage = false;
        convUpdate.coverageSince = now;
      } else if (waitingMs >= BUYER_COVERAGE_GRACE_MS) {
        convUpdate.needsCoverage = true; // عدّى النص ساعة → افتحها للتغطية
      }
      // ...وفي كل الحالات بنبعت الرسالة لواتساب صاحبها لو مش أونلاين.
      // fire-and-forget عن قصد: وصول رسالة العميل للنظام أهم من التحويل، فلازم
      // فشل واتساب (أو خط الموظفين مقفول) ما يوقّفش حفظ الرسالة.
      void relayInboundToOwner({
        conversationId,
        conversation: { ...prevConv, ...convUpdate } as Parameters<typeof relayInboundToOwner>[0]['conversation'],
        text: preview,
        // The owner's WhatsApp reply must go back out on the number the customer used.
        line: line.id,
      }).catch((e) => console.error('[owner-relay] inbound relay failed', e));
    } else if (ownerUid !== 'AI') {
      // AI-owned threads are deliberately excluded: every moderator's listener
      // already includes 'AI', so they are visible without the flag.
      try {
        const { getOnShiftModeratorSet } = await import('@/lib/shift-service');
        const { uids } = await getOnShiftModeratorSet();
        // القاعدة نفسها بقت في `ownership.ts` عشان البوابة تنادي نفس السطر —
        // وهي كمان بتحترم `coveredBy` دلوقتي فالمحادثة ما تفضلش تنطّ في وش
        // الشيفت مع كل رسالة بعد ما حد استلمها فعلاً (شوف `coverageOnInbound`).
        const shouldCover = coverageOnInbound(prevConv as OwnableConversation, uids);
        if (shouldCover !== null) {
          convUpdate.needsCoverage = shouldCover;
          convUpdate.coverageSince = shouldCover ? now : null;
        }
      } catch {
        /* Shift lookup unavailable — leave the flag untouched rather than guessing.
           A stale true is harmless (it just stays visible); a wrong false would hide
           the customer from the people who could actually answer. */
      }
    }
    // FOLLOW-UP REPLY TRACKING: if this client was awaiting a reply to a smart follow-up,
    // mark it replied — clears the "followed-up & no-reply" tag and feeds the stats dashboard.
    if (prevConv.followUpAwaitingReply === true) {
      convUpdate.followUpAwaitingReply = false;
      convUpdate.followUpRepliedAt = now;
      convUpdate.tags = FieldValue.arrayRemove('followed_up_no_reply');
      // CLEAN SEQUENCE STOP: the lead re-engaged → hand the live conversation back to the AI /
      // human and reset the cold follow-up sequence. Without this, after they go quiet again the
      // engine would RESUME mid-sequence (e.g. fire a "last-chance" offer at someone who just
      // replied). Cleared history = if they truly ghost again, a fresh gentle nudge starts over.
      convUpdate.smartFollowUpHistory = [];
      if (prevConv.followUpReplied !== true) {
        convUpdate.followUpReplied = true;
        const repliedSeg = prevConv.lastFollowUpSegment as string | undefined;
        try {
          await db.collection('whatsapp_stats').doc('follow_up').set(
            {
              peopleReplied: FieldValue.increment(1),
              ...(repliedSeg ? { segmentsReplied: { [repliedSeg]: FieldValue.increment(1) } } : {}),
              updatedAt: now,
            },
            { merge: true },
          );
        } catch { /* non-fatal */ }
      }
    }

    await convRef.update(convUpdate);
  } else {
    const convData: Record<string, unknown> = {
      clientName: profileName,
      // No phone → the thread is keyed by the BSUID and `phonePending` marks it,
      // exactly like a gateway `@lid` thread (src/lib/gateway/save.ts). The
      // inbox already renders and addresses those; nothing downstream may treat
      // `clientPhone` as a string.
      clientPhone: identity.phone ? normalizePhone(identity.phone) : null,
      ...(identity.userId ? { clientUserId: identity.userId } : {}),
      ...(identity.username ? { clientUsername: identity.username } : {}),
      ...(identity.phone ? {} : { phonePending: true }),
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'inbound',
      unreadCount: 1,
      status: 'active',
      messageCount: 1,
      firstMessageAt: now,
      source: isCtwa ? 'ad' : 'unknown',
      entryPoint: isCtwa ? 'ctwa' : 'organic',
      isInServiceWindow: true,
      serviceWindowExpiresAt: Timestamp.fromMillis(windowBaseMs + 24 * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    };

    if (isCtwa) {
      convData.ctwaClid = referral.ctwa_clid;
      convData.fepExpiresAt = fepExpiry;
      // `body` is NOT stored. Meta sends the entire ad creative here — commonly
      // 1,000-2,500 characters of marketing copy with hashtags — and it was written to
      // every CTWA conversation while being read by absolutely nothing. It was by far
      // the largest field on the hottest document in the system, shipped to every open
      // dashboard on load and again on every snapshot. `headline` (shown in the client
      // info panel) and `sourceId` (used for campaign attribution) are the only parts
      // anything consumes; sourceUrl/sourceType are kept because they are a few bytes
      // and are useful when debugging attribution.
      convData.referral = {
        sourceUrl: referral.source_url || null,
        headline: referral.headline || null,
        sourceId: referral.source_id || null,
        sourceType: referral.source_type || null,
      };
    }

    await convRef.set(convData);

    // CRM clients are keyed by phone; a username-only customer gets one the day
    // their number becomes known (same as a gateway lid thread).
    //
    // Cveeez line only. `clients` is the CV-task CRM (designers, task counts, spend);
    // auto-creating a record for every PromptMaster enquiry would fill it with people
    // who never ordered a CV. The PromptMaster sales line never auto-created one
    // before either, so this keeps its behaviour unchanged.
    let clientId = identity.phone && line.id === 'cveeez' ? await findClientByPhone(normalizePhone(identity.phone)) : null;
    if (!clientId && identity.phone && line.id === 'cveeez') {
      // Auto-create a CRM client record on first inbound so every customer who
      // messages us is saved (name + phone). Only for brand-new conversations
      // with no existing client → at most one create, no extra reads. Dynamic
      // import avoids a circular dependency (pipeline.ts imports from this file).
      try {
        const { createClientFromWhatsApp } = await import('./pipeline');
        clientId = await createClientFromWhatsApp({
          phone: normalizePhone(identity.phone),
          name: profileName,
        });
      } catch (e) {
        console.error('Auto-create client on first inbound failed (non-fatal):', e);
      }
    }
    if (clientId) {
      await convRef.update({ clientId });
    }
  }
  return { conversationId, address, phone: identity.phone, userId: identity.userId };
}

/**
 * Upload inbound media to R2 and update Firestore message.
 * Called from webhook after() so it runs AFTER the 200 response.
 */
export async function uploadInboundMedia(
  messageWamid: string,
  mediaId: string,
  mimeType?: string,
  lineId: OfficialLineId = 'cveeez',
): Promise<string | null> {
  const db = getDb();
  const line = officialLine(lineId);
  const msgRef = db.collection(line.messages).doc(messageWamid);

  try {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');

    // Each number is its own Meta app: a PromptMaster media id only resolves (and only
    // downloads) with the PromptMaster token. Until this branch existed, inbound images and
    // voice notes on that line were never stored at all — the chat showed an empty bubble.
    let mediaBuffer: Buffer;
    if (line.id === 'promptmaster') {
      const { salesGetMediaUrl, salesDownloadMedia } = await import('@/lib/whatsapp-sales-api');
      mediaBuffer = await salesDownloadMedia(await salesGetMediaUrl(mediaId));
    } else {
      const { getMediaUrl, downloadMedia } = await import('@/lib/whatsapp-api');
      mediaBuffer = await downloadMedia(await getMediaUrl(mediaId));
    }
    const ext = mimeToExtension(mimeType || 'application/octet-stream');
    const filePath = `whatsapp-media/${line.id === 'promptmaster' ? 'sales/' : ''}${Date.now()}-${mediaId}.${ext}`;

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: filePath,
        Body: mediaBuffer,
        ContentType: mimeType || 'application/octet-stream',
        CacheControl: 'public, max-age=31536000',
      })
    );

    const publicUrl = `${R2_PUBLIC_URL}/${filePath}`;
    await msgRef.update({ 'content.mediaUrl': publicUrl, updatedAt: FieldValue.serverTimestamp() });
    console.log(`Media uploaded to R2 for message ${messageWamid}: ${publicUrl}`);
    return publicUrl;
  } catch (mediaError) {
    console.error(`Failed to upload media for message ${messageWamid}:`, mediaError);
    return null;
  }
}

// Resolve a human display name for an outbound sender id. Cached per warm
// instance so Firestore reads stay near-zero. AI/system ids are skipped
// (the UI already badges them) so they incur no read at all.
const SYSTEM_SENDER_IDS = new Set(['ai-auto-reply', 'ai-hybrid-reply', 'escalation-system']);
const senderNameCache = new Map<string, string>();
export async function resolveSenderName(sentBy: string): Promise<string | undefined> {
  if (!sentBy || SYSTEM_SENDER_IDS.has(sentBy)) return undefined;
  if (senderNameCache.has(sentBy)) return senderNameCache.get(sentBy) || undefined;
  try {
    const snap = await getDb().collection('users').doc(sentBy).get();
    const name = snap.exists ? String((snap.data() as Record<string, unknown>)?.name || '') : '';
    if (name) senderNameCache.set(sentBy, name);
    return name || undefined;
  } catch {
    return undefined;
  }
}

export async function saveOutboundMessage(data: {
  to: string;
  type: WhatsAppMessageType;
  content: MessageContent;
  waMessageId: string;
  sentBy: string;
  clientName?: string;
  aiProvider?: string; // for AI replies: which engine produced it (gemini / diffgemma-fallback / …)
  deliveryPolicy?: boolean; // Set only by the authenticated delivery-policy send route.
  campaignName?: string; // for broadcast sends: stored in metadata (non-visible), never sent to the client
  /**
   * True for machine-initiated sends (broadcast, scheduled queue, cross-sell). These
   * carry a real moderator uid in `sentBy` — the person who QUEUED the campaign — so
   * the name-based isHumanSender test cannot tell them apart from someone actually
   * replying. Without this flag a broadcast blast would clear needsCoverage on a
   * customer who is still waiting for an answer, and flip lastMessageDirection to
   * 'outbound' so the reconcile cron could never put them back.
   */
  automated?: boolean;
  /** The thread to file under when it is not simply `stripPlus(to)` (see below). */
  conversationId?: string;
  /** Which official number sent it (official-line.ts). Default = Cveeez. */
  line?: OfficialLineId;
}): Promise<void> {
  const db = getDb();
  const line = officialLine(data.line);
  const now = Timestamp.now();
  let conversationId = data.conversationId || stripPlus(data.to);
  const from = line.phoneNumberId();

  const sentByName = await resolveSenderName(data.sentBy);

  // The thread is normally keyed by the address. Two exceptions, both from
  // username-era identities (src/lib/whatsapp/identity.ts): a BSUID-keyed
  // thread that later learned the phone is still answered on the phone, and a
  // phone-keyed thread could in principle be answered on the BSUID. Look the
  // thread up by the other key only when nothing sits at the derived id —
  // one extra query, never on the common path.
  let convRef = db.collection(line.conversations).doc(conversationId);
  let convSnap = await convRef.get();
  // Skipped for automated sends (broadcast / scheduled / cross-sell): those go to
  // phone lists where a missing thread is the norm, and the extra query per
  // recipient would dwarf the benefit.
  if (!convSnap.exists && !data.conversationId && !data.automated) {
    const byKey = isBsuid(data.to)
      ? await db.collection(line.conversations).where('clientUserId', '==', data.to).limit(1).get()
      : await db.collection(line.conversations).where('clientPhone', '==', normalizePhone(data.to)).limit(1).get();
    if (!byKey.empty) { convSnap = byKey.docs[0]; convRef = convSnap.ref; conversationId = convSnap.id; }
  }

  const msgRef = db.collection(line.messages).doc(data.waMessageId);
  await msgRef.set({
    conversationId,
    from: normalizePhone(from),
    to: normalizePhone(data.to),
    direction: 'outbound',
    type: data.type,
    content: stripUndefined(data.content),
    status: 'sent',
    sentBy: data.sentBy,
    automated: isAutomatedEvidence({ id: data.waMessageId, sentBy: data.sentBy, automated: data.automated, metadata: { campaignName: data.campaignName } }),
    ...(sentByName ? { sentByName } : {}),
    ...(data.aiProvider ? { aiProvider: data.aiProvider } : {}),
    timestamp: now,
    metadata: { phoneNumberId: from, ...(data.campaignName ? { campaignName: data.campaignName } : {}) },
    createdAt: now,
    updatedAt: FieldValue.serverTimestamp(),
  });

  const preview = getMessagePreview(data.type, data.content);

  if (convSnap.exists) {
    const convData = convSnap.data();
    // Is this a real person replying, as opposed to the AI or an automation? Used
    // both for lastHumanReplyAt below and for clearing the coverage queue.
    // اتنقلت لـ`ownership.ts` عشان مسار البوابة يستخدم نفس التعريف بالحرف —
    // القناتين بقى عليهم نفس نموذج الملكية، فلازم يجاوبوا نفس الإجابة على
    // «ده بني آدم رد ولا أوتوميشن؟».
    const sb = data.sentBy || '';
    const isHumanReply = isHumanSender(sb, data.automated);

    const updateData: Record<string, unknown> = {
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      messageCount: FieldValue.increment(1),
      updatedAt: now,
    };

    if (data.deliveryPolicy === true) updateData.policySentAt = now;

    // Only a HUMAN reply takes the customer out of the coverage queue. Clearing it on
    // every outbound looked tidy but was a trap: an automated nudge (smart-follow-up,
    // feedback, opt-out ack, broadcast) would drop a still-waiting customer out of the
    // queue, and because it also flips lastMessageDirection to 'outbound' the
    // shift-escalation cron — which only scans inbound-last threads — could never put
    // them back. They would stay invisible to every moderator indefinitely.
    if (isHumanReply) {
      updateData.needsCoverage = false;
      updateData.coverageSince = null;
      // ── العدّاد ده معناه «العميل بعت وحد لسه ما ردّش» ─────────────────────
      // كان بيتصفّر بـ**فتح** المحادثة بس (`markConversationRead`). الرد نفسه
      // مكانش بيلمسه، ومؤثّر فتح المحادثة في لوحة المحادثة بيشتغل على تغيير
      // الـid بس — فرسالة جديدة بتوصل والمحادثة مفتوحة قدامه كانت بتسيب
      // العدّاد مرفوع للأبد رغم إنه ردّ.
      //
      // ده مش شارة غلط وخلاص. `unreadCount > 0` هو **استعلام المرشحين** بتاع
      // كرون `ownership-handoff`، فالمحادثة اللي اتردّ عليها كانت بتفضل مرشّحة
      // للتحويل التلقائي، وأول ما نبضة صاحبها تتأخر 5 دقايق (تاب في الخلفية
      // على موبايل = المتصفح بيجمّد المؤقتات) المحادثة بتروح لزميله وتختفي من
      // عنده — «بيرد على حد وبعدها الرسالة تختفي». وحارس التراكم في التوزيع
      // بيعدّ نفس الحقل، فكان بيوقف الشغل عن مودريتور شغال فعلاً.
      //
      // الرد البشري بس (`isHumanReply`) — البرودكاست والمتابعة الآلية عمرهم ما
      // يعتبروا رد على عميل مستني، وده نفس السبب اللي `needsCoverage` فوق
      // متقيّد بيه بالحرف.
      updateData.unreadCount = 0;

      // ── مين غطّى المحادثة (سياسة الحصرية) ────────────────────────────────
      //
      // مسح `needsCoverage` فوق مقصود — العميل اتردّ عليه فخرج من طابور
      // التغطية. بس مع الحصرية بقى ليه أثر جانبي خطير: المودريتور اللي رد
      // على عميل **مش بتاعه** كان بيفقد المحادثة من قايمته **بمجرد ما يرد**،
      // لأن العلامة الوحيدة اللي كانت بتوريهاله اتشالت. يعني يبعت رسالة
      // لعميل ومايقدرش يشوف رده. (المالك مسكها بنفسه على الإنتاج.)
      //
      // `coveredBy` بيسجّل مين اتدخّل، و`canSeeConversation` بتحترمه — فاللي
      // رد يفضل شايف المحادثة لحد ما صاحبها الأصلي يرجع يرد.
      //
      // ⚠️ دي صلاحية **رؤية** بس: `ownerModerator` و`assignedModerator` وحساب
      // البيع ما بيتغيروش، فالعمولة تفضل لصاحبها زي ما المالك طلب.
      const owner = (convData?.ownerLocked === true && convData?.ownerModerator)
        ? (convData.ownerModerator as string)
        : (convData?.assignedModerator as string | undefined);
      // ⚠️ `arrayUnion` مش إسناد: مودريتورين بيردوا في نفس اللحظة كانوا
      // بيدوسوا على بعض، والأول **يفقد** المحادثة بعد ما رد عليها بالظبط —
      // نفس الباگ اللي الحقل ده اتعمل عشانه، راجع من باب تاني.
      if (owner && owner !== 'AI' && owner !== sb) {
        updateData.coveredBy = FieldValue.arrayUnion(sb);  // غريب اتدخّل → يفضل شايفها
      } else if (owner === sb) {
        updateData.coveredBy = [];              // صاحبها رجع → التغطية انتهت
      }
      // The overnight "AI stood down here" marker is answered by exactly this: a human replying.
      // Left set, the ☀️ badge would stay on the row forever and the morning queue would fill
      // with conversations somebody already handled — noise that trains people to ignore it.
      updateData.needsMorningReview = false;
      updateData.aiStuckReason = null;

      // A human who answers an AI-owned (or ownerless) thread TAKES IT OVER.
      // Without this the thread stayed assignedToAi:true, so once the 6-hour
      // human-activity guard lapsed the AI started replying again on top of a
      // moderator mid-sale — and because moderator stats index on
      // assignedModerator, the work was credited to nobody ('AI' is not a uid).
      // A thread already owned by another human is left alone: ownership, and with
      // it the sale credit, must never move silently.
      const currentOwner = convData?.assignedModerator as string | undefined;
      if (!currentOwner || currentOwner === 'AI') {
        updateData.assignedModerator = sb;
        updateData.assignedToAi = false;
        if (sentByName) updateData.assignedModeratorName = sentByName;
      }

      // ── التصعيد بيتقفل بأول رد بشري ──────────────────────────────────────
      //
      // التصعيد معناه «العميل محتاج بني آدم دلوقتي» — والرد البشري هو بالظبط
      // اللي بيحقّقه. بس مفيش حاجة كانت بتقفله: `escalated` كان بيتمسح في مكان
      // واحد بس (الـAI وهو بيرجع يشتغل بعد 24 ساعة صمت)، ومستند `escalations`
      // كان بيتكتب مرة واحدة وعمره ما بيتحدّث — `resolveEscalation` في
      // escalation-service مش متنادى من أي مكان في المشروع.
      //
      // القياس على الإنتاج (13-Sep-2026): 123 معلّق + 351 مسنود مقابل 6 مقفولين
      // بس، والـ6 دول اتقفلوا يدوي من MCP. يعني عدّاد «تصعيد معلّق» كان بيعدّ
      // كل تصعيد حصل في التاريخ، حتى اللي المودريتور خلّصه من شهور.
      //
      // ده هنا بالذات لنفس سبب `hasReceivedQuote` تحت: كل رد بشري بيعدّي من
      // الدالة دي. مسار الكلمة المفتاحية في ai-handler بيرفع `escalated` من غير
      // مستند، فـ`escalationId` ممكن يكون ناقص — العَلَم بيتمسح في الحالتين.
      if (convData?.escalated === true) {
        updateData.escalated = false;
        const escalationId = convData.escalationId as string | undefined;
        if (escalationId) {
          try {
            await db.collection('escalations').doc(escalationId).update({
              status: 'resolved',
              resolvedAt: now,
              resolvedBy: sb,
              resolvedByName: sentByName || null,
              resolution: 'human_replied',
            });
          } catch { /* غير حرِج — الرسالة اتبعتت فعلاً والعَلَم على المحادثة اتمسح */ }
        }
      }
    }

    if (data.sentBy && !['auto-follow-up', 'ai-auto-reply', 'ai-hybrid-reply', 'escalation-system', 'feedback-system', 'optout-system', 'smart-follow-up'].includes(data.sentBy)) {
      updateData.autoFollowUpsSent = 0;
      updateData.lastAutoFollowUpAt = null;
    }

    // Track the last HUMAN moderator reply so the smart-follow-up engine can defer to an actively-
    // handling human. A chat-panel reply doesn't set aiPaused/escalated, so this timestamp is the
    // recency signal the engine uses (mirrors the webhook's 6h handoff guard). AI/system senders are
    // excluded (they all start with 'ai' or end with '-system', plus the few named automations).
    if (isHumanReply) {
      updateData.lastHumanReplyAt = now;
      // أول رد بشري (أكتوبر 2026): بعده shift-escalation مابيحوّلش المحادثة أوتوماتيك
      // (escalation-policy.ts)، والتأخير بعد كده شغل نظام الـSLA.
      if (!convData?.firstModeratorReplyAt) {
        updateData.firstModeratorReplyAt = now;
      }
    }

    // ── كشف السعر في رد المودريتور البشري ────────────────────────────────────
    //
    // `hasReceivedQuote` كان بيتحط من مسار الـAI **بس**. القياس على الإنتاج بعد
    // تحويل البورد للاشتقاق: 144 من 194 محادثة بانت «في محادثة» وأغلبها عملاء
    // وصلهم سعر فعلاً من بني آدم — فبانوا كأنهم لسه في أول الطريق.
    //
    // والضرر التاني أهم: `night-sale` بيطابق الإيصال الوارد مع
    // `lastQuotedAmounts` عشان يفتح التاسك أوتوماتيك. عميل سعّرله مودريتور
    // بشري مكانش عنده أرقام يطابق عليها، فالمطابقة التلقائية كانت شغالة
    // لعملاء الـAI بس.
    //
    // هنا بالذات لأنها **نقطة الاختناق**: كل رد بشري بيعدّي من الدالة دي —
    // الداشبورد، وخط المبيعات، وأدوات MCP، وتحويل الواتساب. حطها في أي مكان
    // تاني وهتفوت مسار.
    //
    // مزلاج: بيتحط ومش بيتشال. رسالة بعدين من غير سعر مش بتلغي إن العميل شاف سعر.
    if (isHumanReply && data.type === 'text') {
      const quoted = extractQuotedAmounts((data.content as { text?: string })?.text || '');
      if (quoted.length > 0) {
        Object.assign(updateData, quoteUpdate(quoted, now));
      }
    }

    if (!convData?.firstResponseAt) {
      updateData.firstResponseAt = now;
      if (convData?.firstMessageAt) {
        updateData.responseTimeSeconds = Math.round((Date.now() - convData.firstMessageAt.toMillis()) / 1000);
      }
    }

    // QUOTE SIGNAL: any human/bot reply (NOT the follow-up engine itself) that contains a price
    // flags the lead as "quoted" so the smart follow-up engine targets them as `details_no_buy`
    // (got the price, didn't buy) instead of `cold_silent`. Previously only the bot's own
    // auto-sent prices set this, so leads a HUMAN moderator quoted were mis-segmented.
    //
    // The ACTUAL amounts are captured on EVERY priced reply (not just the first): the night-sale
    // auto-close matches an incoming receipt against lastQuotedAmounts, and a customer quoted by
    // a HUMAN at 18:00 who pays at 02:00 previously had no amounts stored at all — their receipt
    // could only match catalog-exact or sit until morning. Newest priced reply wins, mirroring
    // the AI path's semantics in ai-handler. Arabic-Indic digits are normalized first — a price
    // typed as "٢٥٠ جنيه" never matched the ASCII \d regex.
    // ⚠️ A RECEIPT IS NOT A QUOTE. Every automated "money arrived" message states an
    // amount — "💰 المبلغ: 150 EGP", "✅ تم تأكيد الدفع (250 ج.م)" — and those were
    // being captured here as the conversation's newest quote, overwriting the real
    // one. Live case 201554499107 (2026-08-06): the AI quoted ٢٥٠, the client paid a
    // 150 deposit, the payment-system confirmation then rewrote lastQuotedAmounts to
    // [150]. That value is what night-sale matches the NEXT receipt against, so the
    // system had quietly started validating payments against its own last payment —
    // a feedback loop where any repeat of the deposit amount looks like full payment.
    const REPORTS_MONEY_RECEIVED = new Set([
      'payment-system', 'ai-night-sale', 'ai-funnel-unlock', 'funnel-auto-unlock',
    ]);
    // "تم استلام" alone also opens ordinary acknowledgements ("تم استلام طلبك،
    // السعر 250 جنيه") — excluding those would drop a REAL quote. It only counts
    // when it is about money.
    const looksLikeReceiptConfirmation =
      /تم استلام\s*(?:ال)?(?:مبلغ|دفع|عربون|إيصال|ايصال)|تم تأكيد الدفع|تم تأكيد استلام|وصل(?:ت|ني) الدفع|💰\s*المبلغ/.test(
        (data.content as { text?: string })?.text || '',
      );
    if (
      data.type === 'text'
      && data.sentBy !== 'smart-follow-up'
      && !REPORTS_MONEY_RECEIVED.has(String(data.sentBy || ''))
      && !looksLikeReceiptConfirmation
    ) {
      const outText = (data.content as { text?: string })?.text || '';
      const asciiText = outText.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
      // جني[هة]: "350جنية" (ة) is the common colloquial spelling and was silently
      // dropped, so a price a MODERATOR revised never reached lastQuotedAmounts.
      const amounts = [...asciiText.matchAll(/(\d{3,4})\s*(?:جني[هة]|ج\.م|EGP|ج(?![؀-ۿ]))/gi)]
        .map((m) => parseInt(m[1], 10))
        .filter((n) => Number.isFinite(n) && n >= 100 && n <= 5000);
      if (amounts.length) {
        if (!convData?.hasReceivedQuote) {
          updateData.hasReceivedQuote = true;
          updateData.quoteSentAt = now;
        }
        updateData.lastQuotedAmounts = [...new Set(amounts)].slice(0, 8);
        updateData.lastQuotedAt = now;
      }
    }

    if (typeof updateData.assignedModerator === 'string') {
      const result = await (async () => {
        const assignmentDb = db;
        const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: line.conversations, conversationId, to: sb, name: sentByName, reason: 'manual', by: sb, guard: c => !c.assignedModerator || c.assignedModerator === 'AI' };
        return assignmentDb.runTransaction(async tx => {
          const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
          const currentSnap = await tx.get(assignmentRef);
          const callerPatch: Record<string, unknown> = updateData;
          const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
          const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
          if (currentSnap.exists) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
          return result;
        });
      })();
    } else await convRef.update(updateData);
  } else {
    await convRef.set({
      clientName: data.clientName || '',
      clientPhone: normalizePhone(data.to),
      lastMessage: preview,
      lastMessageAt: now,
      lastMessageDirection: 'outbound',
      unreadCount: 0,
      status: 'active',
      messageCount: 1,
      firstMessageAt: now,
      firstResponseAt: now,
      source: 'unknown',
      isInServiceWindow: false,
      createdAt: now,
      updatedAt: now,
    });
  }
}

export async function updateMessageStatus(
  messageId: string,
  status: WhatsAppMessageStatus,
  errorCode?: number,
  errorMessage?: string,
  lineId: OfficialLineId = 'cveeez',
): Promise<void> {
  const db = getDb();
  const msgRef = db.collection(officialLine(lineId).messages).doc(messageId);
  const snap = await msgRef.get();
  if (!snap.exists) return;

  const updateData: Record<string, unknown> = { status, updatedAt: FieldValue.serverTimestamp() };
  if (errorCode !== undefined) {
    updateData['metadata.errorCode'] = errorCode;
    updateData['metadata.errorMessage'] = errorMessage || '';
  }

  // A failed delivery is not a real reply. Invalidate its old quality grade
  // atomically when a delivery crosses the failed/success boundary.
  const conversationId = snap.data()?.conversationId;
  const boundaryChanged = (snap.data()?.status === 'failed') !== (status === 'failed');
  if (boundaryChanged && typeof conversationId === 'string' && conversationId) {
    await db.runTransaction(async tx => {
      const conversationRef = db.collection(officialLine(lineId).conversations).doc(conversationId);
      const conversation = await tx.get(conversationRef);
      tx.update(msgRef, updateData);
      if (conversation.exists) tx.update(conversationRef, { qcEvidenceUpdatedAt: FieldValue.serverTimestamp() });
    });
  } else await msgRef.update(updateData);
}
