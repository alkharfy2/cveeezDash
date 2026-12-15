import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { sendCustomerWahaText } from './customer-send';
import { generateBrandReply } from '../brands/brand-ai';
import { hasBuiltInBrain } from '../brands/knowledge';
import { resolveRegistryBrand } from '../brands/registry';
import { getBrandRegistry } from '../brands/server';
import { canAiAutoReply } from '../whatsapp/ai-policy-gate';
// Gateway AI co-pilot (suggestion-only, D1). Mirrors messenger/ai-suggestion.ts on gateway_*
// collections, BRAND-GATED (B2, runtime-aware) and cost-guarded. Reuses the PURE generateAutoReply
// (NOT scheduleAiProcessing — Phase-0 review A1). Never auto-sends.
import { getDb, Timestamp } from '../whatsapp/db';
import { isAiEnabledBrand, resolveBrand } from './brands';
import { shouldSkipAi } from '../ai-skip-rules';
import type { GatewayBrand } from '../types/gateway';
import { filterGatewayHistoryMessages, isSanadAiBlocked } from '../sanad/gateway/privacy';
export { filterGatewayHistoryMessages } from '../sanad/gateway/privacy';

export interface GatewaySuggestionOptions { syntheticInbound?: string; afterSanadHandoff?: boolean }
type GatewayReply = { reply: string; intent: string; confidence: number; suggestedAction?: string; escalateReason?: string; aiProvider?: string };
export interface GatewaySuggestionDeps {
  generateReply: (input: { brandId: string; clientMessage: string; conversationHistory: string; clientName?: string; customInstructions?: string }) => Promise<GatewayReply>;
}

const SUGGESTIONS_COLLECTION = 'gateway_ai_suggestions';
const CONV_COLLECTION = 'gateway_conversations';
const MSG_COLLECTION = 'gateway_messages';

// Load owner-added brands (merged with seeds by the callers) so runtime aiEnabled toggles work.
export async function loadRuntimeGatewayBrands(): Promise<GatewayBrand[]> {
  try {
    return await getBrandRegistry();
  } catch {
    return [];
  }
}

function stripUndef<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}

export async function saveGatewaySuggestion(
  conversationId: string,
  suggestionDocId: string,
  brandId: string,
  channelNumberId: string,
  messageTimestampMs: number | null,
  suggestion: { suggestedReply: string; intent: string; confidence: number; suggestedAction: string; escalateReason?: string; aiProvider?: string },
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  await db.collection(SUGGESTIONS_COLLECTION).doc(suggestionDocId).set(
    stripUndef({
      conversationId,
      brandId,
      channelNumberId,
      ...suggestion,
      // The timestamp of the message this draft answers — used for reliable staleness (not the AI
      // completion time, which can land after a newer message during slow generation).
      messageTimestamp: messageTimestampMs ? Timestamp.fromMillis(messageTimestampMs) : now,
      shouldAutoSend: false,
      status: 'pending',
      createdAt: now,
    }),
  );
  // Only the intent is mirrored — the other fields had no readers anywhere.
  // See the note in src/lib/whatsapp/starred-replies.ts.
  await db.collection(CONV_COLLECTION).doc(conversationId).set(
    { latestAiIntent: suggestion.intent },
    { merge: true },
  );
}

// Latest pending draft, dropped once superseded (a newer client message OR an operator reply).
export async function getGatewaySuggestion(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db
    .collection(SUGGESTIONS_COLLECTION)
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();
  if (snap.empty) return null;
  const suggestion = snap.docs[0].data();
  try {
    const conv = await db.collection(CONV_COLLECTION).doc(conversationId).get();
    const convData = conv.data();
    const lastMessageAt = (convData?.lastMessageAt as { toMillis?: () => number } | undefined)?.toMillis?.();
    // Prefer the answered-message timestamp; fall back to createdAt for older docs.
    const answered =
      (suggestion.messageTimestamp as { toMillis?: () => number } | undefined)?.toMillis?.() ??
      (suggestion.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.();
    // Drop if the operator has since replied (outbound) OR a newer client message arrived.
    if (convData?.lastMessageDirection === 'outbound') return null;
    if (lastMessageAt && answered && answered < lastMessageAt) return null;
  } catch {
    /* returning the suggestion is safer than breaking the UI */
  }
  return { id: snap.docs[0].id, ...suggestion };
}

// Mark any pending drafts for a conversation as superseded (called when the operator sends).
export async function supersedeGatewaySuggestions(conversationId: string): Promise<void> {
  try {
    const db = getDb();
    const snap = await db
      .collection(SUGGESTIONS_COLLECTION)
      .where('conversationId', '==', conversationId)
      .where('status', '==', 'pending')
      .get();
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { status: 'superseded' }));
    if (!snap.empty) await batch.commit();
  } catch {
    /* non-fatal */
  }
}

// Last `limit` messages (chronological) + latest inbound text + its timestamp. Brand-labeled turns.
export async function buildGatewayHistory(
  conversationId: string,
  brandLabel: string,
  limit = 10,
): Promise<{ history: string; lastInboundText: string | null; lastInboundTsMs: number | null }> {
  const db = getDb();
  const snap = await db.collection(MSG_COLLECTION).where('conversationId', '==', conversationId).orderBy('timestamp', 'desc').limit(limit).get();
  const docs = filterGatewayHistoryMessages(snap.docs.map((d) => d.data())).reverse();
  const fmt = (m: Record<string, unknown>) => {
    const content = (m.content || {}) as { text?: string; caption?: string };
    return content.text || content.caption || '[مرفق]';
  };
  const history = docs.map((m) => `${m.direction === 'inbound' ? 'العميل' : brandLabel}: ${fmt(m)}`).join('\n');
  const lastInbound = [...docs].reverse().find((m) => m.direction === 'inbound');
  const lastInboundText = lastInbound ? fmt(lastInbound) : null;
  const lastInboundTsMs = (lastInbound?.timestamp as { toMillis?: () => number } | undefined)?.toMillis?.() ?? null;
  return { history, lastInboundText: lastInboundText === '[مرفق]' ? null : lastInboundText, lastInboundTsMs };
}

/** بعد كام يوم يبطل سياق الحملة يبقى له معنى. */
const CAMPAIGN_CONTEXT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * ملاحظة سياق عن آخر حملة وصلت العميل — بتتحقن في تعليمات الـAI.
 *
 * Reuses the conversation snapshot already read for the Sanad privacy guard.
 */
async function buildCampaignContextNote(conversation: Record<string, unknown> | undefined): Promise<string | null> {
  try {
    const lc = conversation?.lastCampaign as
      | { name?: string; buttons?: string[]; sentAt?: { toMillis?: () => number } }
      | undefined;
    if (!lc?.sentAt) return null;
    const sentMs = lc.sentAt.toMillis?.() ?? 0;
    if (!sentMs || Date.now() - sentMs > CAMPAIGN_CONTEXT_TTL_MS) return null;

    const hours = Math.max(1, Math.round((Date.now() - sentMs) / 3_600_000));
    const buttons = Array.isArray(lc.buttons) ? lc.buttons.filter(Boolean) : [];
    const options = buttons.length
      ? buttons.map((b, i) => `${i + 1}) ${b}`).join(' · ')
      : null;

    return [
      '── سياق مهم ──',
      `إحنا بعتنا للعميل ده رسالة تسويقية من ${hours} ساعة تقريبًا${lc.name ? ` (حملة: ${lc.name})` : ''}.`,
      options ? `الرسالة كانت فيها الخيارات دي: ${options}` : null,
      options
        ? 'لو العميل رد برقم لوحده (١ / 1 / ٢ / 2 …) فده اختياره من القايمة دي — اتعامل معاه على الأساس ده ومتسألش «تقصد إيه».'
        : null,
      'العميل ممكن يكون مش فاكر إحنا مين — عرّف نفسك باختصار في أول رد.',
    ].filter(Boolean).join('\n');
  } catch {
    return null; // السياق تحسين — فشله مايوقفش الرد
  }
}

// Generate a draft (no persistence). Brand-gated (runtime-aware) + skips trivial acks/emojis for cost.
export async function generateGatewaySuggestion(
  conversationId: string,
  brandId: string,
  clientName?: string,
  runtimeBrands?: GatewayBrand[],
  opts?: GatewaySuggestionOptions,
  deps?: GatewaySuggestionDeps,
): Promise<{ reply: string; intent: string; confidence: number; suggestedAction: string; escalateReason?: string; aiProvider?: string; messageTsMs: number | null } | null> {
  if (process.env.GATEWAY_AI_SUGGESTIONS_DISABLED === 'true') return null;
  if (!isAiEnabledBrand(brandId, runtimeBrands)) return null; // B2 (runtime-aware)

  if (resolveBrand(brandId, runtimeBrands).features?.aiSuggestions === false) return null;
  const brandLabel = resolveBrand(brandId, runtimeBrands).label || 'CVeeez';
  const built = await buildGatewayHistory(conversationId, brandLabel, 10);
  const lastInboundText = opts?.syntheticInbound ?? built.lastInboundText;
  const history = opts?.syntheticInbound ? [built.history, `العميل: ${opts.syntheticInbound}`].filter(Boolean).join('\n') : built.history;
  const lastInboundTsMs = opts?.syntheticInbound ? null : built.lastInboundTsMs;
  if (!lastInboundText) return null;
  // Cost guard: skip trivial acks / emoji-only ("ok", "شكرا", "تمام", 👍) like the official pipeline.
  if (shouldSkipAi(lastInboundText).skip) return null;
  const conversation = (await getDb().collection(CONV_COLLECTION).doc(conversationId).get()).data();
  if (isSanadAiBlocked(conversation)) return null;

  let customInstructions: string | undefined;
  if (brandId === 'cveeez' || brandId === 'promptmaster') try {
    const { getWhatsAppSettings } = await import('@/lib/whatsapp-firestore');
    customInstructions = (await getWhatsAppSettings()).customInstructions || undefined;
  } catch {
    /* non-fatal */
  }

  // سياق الحملة — **مش تحسين، ده شرط صحة**.
  // العميل اللي واصلته رسالة حملة فيها «١ عايز التفاصيل · ٢ كام السعر» بيرد
  // بـ«٢» وخلاص. من غير السطر ده الـAI بيشوف رسالة اسمها «٢» في الفراغ ويرد
  // كلام متلغبط — والحملة كلها بتتحرق على أول رد.
  const campaignNote = await buildCampaignContextNote(conversation);
  if (campaignNote) {
    customInstructions = customInstructions ? `${customInstructions}\n\n${campaignNote}` : campaignNote;
  }

  let result;
  if (deps) {
    result = await deps.generateReply({ brandId, clientMessage: lastInboundText, conversationHistory: history, clientName, customInstructions });
  } else if (brandId === 'promptmaster') {
    const { generateSalesReply } = await import('../sales-ai-service');
    result = await generateSalesReply(lastInboundText, history, clientName, undefined);
  } else if (brandId === 'cveeez') {
    const { generateAutoReply } = await import('@/ai/flows/whatsapp-ai');
    result = await generateAutoReply({ clientMessage: lastInboundText, conversationHistory: history, clientName: clientName || undefined, customInstructions });
  } else {
    result = await generateBrandReply({ brandId, brand: resolveRegistryBrand(brandId, runtimeBrands), clientMessage: lastInboundText, conversationHistory: history, clientName, extraContext: campaignNote });
    if (!result) return null;
  }
  return {
    reply: result.reply,
    intent: result.intent,
    confidence: result.confidence,
    suggestedAction: result.suggestedAction || 'none',
    aiProvider: 'aiProvider' in result ? result.aiProvider : undefined,
    escalateReason: 'escalateReason' in result ? result.escalateReason : undefined,
    messageTsMs: lastInboundTsMs,
  };
}

// Auto path: generate on inbound + persist. Called from the webhook via after(). Coalesces bursts:
// skips if a newer client message already arrived (that message's own after() will draft).
export async function generateAndSaveGatewaySuggestion(
  conversationId: string,
  suggestionDocId: string,
  brandId: string,
  channelNumberId: string,
  triggerTsMs?: number | null,
  opts?: GatewaySuggestionOptions,
): Promise<void> {
  try {
    const runtimeBrands = await loadRuntimeGatewayBrands();
    if (!isAiEnabledBrand(brandId, runtimeBrands)) return;

    const conv = await getDb().collection(CONV_COLLECTION).doc(conversationId).get();
    const convData = conv.data();
    const clientName = (convData?.clientName as string | undefined) || undefined;
    // Coalesce a burst: if a newer message has arrived since this one, let it draft instead.
    const lastMsgMs = (convData?.lastMessageAt as { toMillis?: () => number } | undefined)?.toMillis?.();
    if (triggerTsMs && lastMsgMs && lastMsgMs > triggerTsMs) return;

    const result = await generateGatewaySuggestion(conversationId, brandId, clientName, runtimeBrands, opts);
    if (!result) return;
    await saveGatewaySuggestion(conversationId, suggestionDocId, brandId, channelNumberId, result.messageTsMs, {
      suggestedReply: result.reply,
      intent: result.intent,
      confidence: result.confidence,
      suggestedAction: result.suggestedAction,
      escalateReason: result.escalateReason,
      aiProvider: 'aiProvider' in result ? result.aiProvider : undefined,
    });

    // AUTO-SEND (owner decision 2026-08-04): the evening moderators whose personal numbers these
    // are have quit, so a draft nobody clicks is a customer nobody answers. Every guard lives in
    // canGatewayAutoSend and fails closed — the draft above is already saved, so a refusal here
    // simply leaves the normal suggestion behaviour intact.
    try {
      const { canGatewayAutoSend, recordGatewayAutoSend, recordGatewayAutoSendFailure } =
        await import('./gateway-autosend');
      const decision = await canGatewayAutoSend({
        brandId,
        session: channelNumberId,
        conversationId,
        confidence: result.confidence,
        runtimeBrands,
        conversation: convData || {},
      });
      if (!decision.allowed) {
        console.log(`[gateway-autosend] holding as suggestion for ${gatewayLogRef(conversationId)}: ${decision.reason}`);
        return;
      }

      // ── عنوان الإرسال: الرقم لو موجود، وإلا الـlid ─────────────────────────
      // كان بيطلب `clientPhone` وبس، فمحادثات الـlid (اللي WAHA مش كاشف رقمها)
      // كان بيتخطاها من غير رد — والعميل ده بالذات هو اللي كان مختفي أصلاً.
      // نفس الدالة اللي مسار المودريتور بيستخدمها، فمستحيل يختلفوا.
      const { gatewaySendAddress } = await import('./normalize');
      const customerPhone = (convData?.clientPhone as string | undefined) || '';
      const address = gatewaySendAddress(convData as { clientPhone?: string | null; clientLid?: string | null });
      if (!address) {
        console.warn(`[gateway-autosend] no phone/lid on ${gatewayLogRef(conversationId)} — cannot auto-send`);
        return;
      }

      // Generation takes seconds; a moderator reply / opt-out / pause in that window must win.
      const fresh = (await getDb().collection(CONV_COLLECTION).doc(conversationId).get()).data() ?? convData ?? {};
      if (fresh.escalated === true || fresh.aiPaused === true || isSanadAiBlocked(fresh)) {
        console.log(`[gateway-autosend] ${gatewayLogRef(conversationId)} is escalated/paused/opted-out — suggestion only`);
        return;
      }
      // The draft answers the customer's last message; anything sent after it (a moderator from the dashboard or the
      // phone, a campaign) already answered — a dashboard reply doesn't touch the fields the policy reads.
      if (fresh.lastMessageDirection === 'outbound') {
        const latest = opts?.afterSanadHandoff ? await getDb().collection(MSG_COLLECTION)
          .where('conversationId', '==', conversationId).orderBy('timestamp', 'desc').limit(1).get() : null;
        if (latest?.docs[0]?.data().sentBy !== 'sanad-system') {
          console.log(`[gateway-autosend] ${gatewayLogRef(conversationId)} was answered during generation — suggestion only`);
          return;
        }
      }

      const { saveGatewayOutboundMessage } = await import('./save');
      let providerMessageId: string | null = null;
      try {
        if (!(await canAiAutoReply({ conversationId, collection: 'gateway_conversations', brand: brandId, conversation: fresh, nowMs: Date.now(), runtimeBrands })).allowed) return;
        // A human reply after delivery clears this normally; a failed mirror must not lose the hand-off.
        if (!hasBuiltInBrain(brandId) && result.suggestedAction === 'escalate') {
          await getDb().collection(CONV_COLLECTION).doc(conversationId).set({ escalated: true, escalatedAt: Timestamp.now(), escalationReason: 'brand_ai:' + (result.escalateReason || 'unknown_info') }, { merge: true });
        }
        providerMessageId = await sendCustomerWahaText({ collection: CONV_COLLECTION, conversationId }, channelNumberId, address, result.reply);
      } catch (sendErr) {
        await recordGatewayAutoSendFailure(channelNumberId, 'ai');
        console.error(`[gateway-autosend] send failed on ${channelNumberId}:`, safeErrorDetail(sendErr));
        return;
      }

      await saveGatewayOutboundMessage({
        session: channelNumberId,
        brandId,
        channelNumberDisplay: (convData?.channelNumberDisplay as string | undefined) || null,
        customerPhone: customerPhone || null,
        customerLid: (convData?.clientLid as string | undefined) ?? null,
        conversationId,
        text: result.reply,
        providerMessageId: providerMessageId || '',
        sentBy: 'ai-gateway',
        sentByName: 'AI',
      });
      await recordGatewayAutoSend(channelNumberId, conversationId);
      console.log(`[gateway-autosend] auto-sent on ${channelNumberId} for ${gatewayLogRef(conversationId)}`);
    } catch (autoErr) {
      console.error('[gateway-autosend] auto-send path failed (non-fatal):', safeErrorDetail(autoErr));
    }
  } catch (err) {
    console.error('[gateway-ai] suggestion generation failed (non-fatal):', safeErrorDetail(err));
  }
}
