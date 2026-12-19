import { safeErrorDetail } from '@/lib/sanad/redact';
import { gatewayLogRef } from '@/lib/sanad/gateway/ids';
import { sendCustomerWahaText } from './customer-send';
import { RecipientSuppressed, SuppressionUnavailable } from './suppression';
import { generateBrandReply } from '../brands/brand-ai';
import { hasBuiltInBrain } from '../brands/knowledge';
import { normalizeBrand, resolveRegistryBrand } from '../brands/registry';
import { getBrandRegistry } from '../brands/server';
import { canAiAutoReply } from '../whatsapp/ai-policy-gate';
// Gateway drafts use the pure generateAutoReply. Only the guarded webhook/handoff path may send.
import { getDb, Timestamp } from '../whatsapp/db';
import { isAiEnabledBrand, resolveBrand } from './brands';
import { shouldSkipAi } from '../ai-skip-rules';
import type { GatewayBrand } from '../types/gateway';
import { filterGatewayHistoryMessages, isSanadAiBlocked } from '../sanad/gateway/privacy';
export { filterGatewayHistoryMessages } from '../sanad/gateway/privacy';

export interface GatewaySuggestionOptions { syntheticInbound?: string; afterSanadHandoff?: boolean }
export type GatewaySuggestionOutcome = { sent: boolean; reason: string };
type GatewayReply = { reply: string; intent: string; confidence: number; suggestedAction?: string; escalateReason?: string; aiProvider?: string };
export interface GatewaySuggestionDeps {
  generateReply: (input: { brandId: string; clientMessage: string; conversationHistory: string; clientName?: string; customInstructions?: string }) => Promise<GatewayReply>;
}

const SUGGESTIONS_COLLECTION = 'gateway_ai_suggestions';
const CONV_COLLECTION = 'gateway_conversations';
const MSG_COLLECTION = 'gateway_messages';

// Load owner-added brands (merged with seeds by the callers) so runtime aiEnabled toggles work.
export async function loadRuntimeGatewayBrands(freshBrandId?: string): Promise<GatewayBrand[]> {
  try {
    // The registry caches settings for five minutes. Re-read the owner's switches for a handoff.
    if (freshBrandId) {
      const brand = await getDb().collection('gateway_brands').doc(freshBrandId).get();
      return brand.exists ? [normalizeBrand(freshBrandId, brand.data())] : [];
    }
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
  const batch = db.batch();
  batch.set(db.collection(SUGGESTIONS_COLLECTION).doc(suggestionDocId),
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
  // A draft must never recreate a conversation deleted during generation.
  batch.update(db.collection(CONV_COLLECTION).doc(conversationId), { latestAiIntent: suggestion.intent });
  await batch.commit();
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
  if (!conversation || isSanadAiBlocked(conversation)) return null;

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

// Slot diagnostics include counts and confidence scores. Persist only fixed codes.
const suggestionReasons = new Set([
  'brand_ai_disabled', 'newer_message', 'no_reply', 'no_address', 'conversation_missing',
  'escalated_or_paused', 'answered_during_generation', 'handoff_changed', 'send_failed', 'error', 'sent',
  'env_kill_switch', 'brand_autosend_disabled', 'no_session', 'low_confidence', 'outside_ai_shift_window',
  'conversation_required', 'ai_policy', 'line_suggestion_only', 'ai_disabled', 'outside_ai_window', 'human_active',
  'opted_out', 'suppression_unavailable', 'ai_paused', 'moderator_in_conversation', 'human_replied_recently',
  'brand_policy_unmapped', 'policy_unavailable', 'number_halted_after_failures', 'daily_cap_reached',
  'conversation_cooldown', 'limit_check_error',
]);
export function gatewaySuggestionReason(reason: unknown): string {
  if (typeof reason !== 'string') return 'error';
  if (reason.startsWith('low_confidence_')) return 'low_confidence';
  if (reason.startsWith('daily_cap_reached_')) return 'daily_cap_reached';
  return suggestionReasons.has(reason) ? reason : 'error';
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
  stillRouting?: (conversation: FirebaseFirestore.DocumentData) => Promise<boolean>,
): Promise<GatewaySuggestionOutcome> {
  const anyHour = opts?.afterSanadHandoff === true;
  const held = (reason: string) => ({ sent: false, reason: gatewaySuggestionReason(reason) });
  try {
    const runtimeBrands = await loadRuntimeGatewayBrands(anyHour ? brandId : undefined);
    if (!isAiEnabledBrand(brandId, runtimeBrands)) return held('brand_ai_disabled');

    const ref = getDb().collection(CONV_COLLECTION).doc(conversationId);
    const convData = (await ref.get()).data();
    if (!convData) return held('conversation_missing');
    const clientName = (convData.clientName as string | undefined) || undefined;
    const lastMsgMs = convData.lastMessageAt?.toMillis?.();
    if (triggerTsMs && lastMsgMs && lastMsgMs > triggerTsMs) return held('newer_message');

    const result = await generateGatewaySuggestion(conversationId, brandId, clientName, runtimeBrands, opts);
    if (!result?.reply?.trim()) return held('no_reply');
    await saveGatewaySuggestion(conversationId, suggestionDocId, brandId, channelNumberId, result.messageTsMs, {
      suggestedReply: result.reply,
      intent: result.intent,
      confidence: result.confidence,
      suggestedAction: result.suggestedAction,
      escalateReason: result.escalateReason,
      aiProvider: result.aiProvider,
    });

    const { canGatewayAutoSend, gatewayAutoSendSwitches, recordGatewayAutoSend, recordGatewayAutoSendFailure } =
      await import('./gateway-autosend');
    const decision = await canGatewayAutoSend({
      brandId, session: channelNumberId, conversationId, confidence: result.confidence,
      runtimeBrands, conversation: convData, anyHour,
    });
    if (!decision.allowed) return held(decision.reason);

    const { gatewaySendAddress } = await import('./normalize');
    const fresh = (await ref.get()).data();
    if (!fresh) return held('conversation_missing');
    const address = gatewaySendAddress(fresh);
    if (!address) return held('no_address');

    // The Sanad acknowledgement is the only outbound that may precede a sales reply.
    const checkReply = async (current: FirebaseFirestore.DocumentData): Promise<string | null> => {
      if (current.escalated === true || current.aiPaused === true || isSanadAiBlocked(current)) return 'escalated_or_paused';
      if (anyHour && current.sanad?.lastStaffMessageAtMs >= current.sanad?.handoff?.atMs) return 'answered_during_generation';
      if (current.lastMessageDirection === 'outbound') {
        const latest = anyHour ? await getDb().collection(MSG_COLLECTION)
          .where('conversationId', '==', conversationId).orderBy('timestamp', 'desc').limit(1).get() : null;
        if (latest?.docs[0]?.data().sentBy !== 'sanad-system') return 'answered_during_generation';
      } else if (current.lastMessageAt?.toMillis?.() > (lastMsgMs ?? 0)) {
        return 'newer_message';
      }
      return null;
    };
    const blocked = await checkReply(fresh);
    if (blocked) return held(blocked);

    const { saveGatewayOutboundMessage } = await import('./save');
    const finalPolicy = async (current: FirebaseFirestore.DocumentData, brands: GatewayBrand[]) => {
      const policy = await canAiAutoReply({ conversationId, collection: CONV_COLLECTION, brand: brandId,
        conversation: current, nowMs: Date.now(), runtimeBrands: brands, anyHour });
      return policy.allowed ? null : policy.reason || 'ai_policy';
    };
    // WAHA pauses for typing. Check the lease, owner switches and human activity after that pause.
    const handoffCheck = async (): Promise<string | null> => {
      const [snap, brands] = await Promise.all([ref.get(), loadRuntimeGatewayBrands(brandId)]);
      const current = snap.data();
      if (!current) return 'conversation_missing';
      if (gatewaySendAddress(current) !== address) return 'handoff_changed';
      const switches = await gatewayAutoSendSwitches({ brandId, runtimeBrands: brands }, { deferAiEnabledToPolicy: true });
      if (!switches.ok) return switches.reason;
      if (!isAiEnabledBrand(brandId, brands)) return 'brand_ai_disabled';
      const denied = await checkReply(current) ?? await finalPolicy(current, brands);
      if (denied) return denied;
      if (stillRouting && !await stillRouting(current)) return 'handoff_changed';
      return null;
    };
    if (!anyHour) {
      const refusal = await finalPolicy(fresh, runtimeBrands);
      if (refusal) return held(refusal);
    }
    // A human reply after delivery clears this normally; a failed mirror must not lose the hand-off.
    if (!hasBuiltInBrain(brandId) && result.suggestedAction === 'escalate') {
      await ref.update({ escalated: true, escalatedAt: Timestamp.now(), escalationReason: 'brand_ai:' + (result.escalateReason || 'unknown_info') });
    }
    let providerMessageId: string | null = null;
    let refusal: string | null = null;
    try {
      providerMessageId = await sendCustomerWahaText({ collection: CONV_COLLECTION, conversationId }, channelNumberId,
        address, result.reply, { beforeSend: anyHour ? async () => {
          try { refusal = await handoffCheck(); } catch { refusal = 'error'; }
          return !refusal;
        } : undefined });
    } catch (sendErr) {
      if (refusal) return held(refusal);
      if (sendErr instanceof RecipientSuppressed) return held('opted_out');
      if (sendErr instanceof SuppressionUnavailable) return held('suppression_unavailable');
      await recordGatewayAutoSendFailure(channelNumberId, 'ai');
      console.error('[gateway-autosend] send_failed', gatewayLogRef(conversationId), safeErrorDetail(sendErr));
      return held('send_failed');
    }

    await saveGatewayOutboundMessage({
      session: channelNumberId,
      brandId,
      channelNumberDisplay: fresh.channelNumberDisplay || null,
      customerPhone: fresh.clientPhone || null,
      customerLid: fresh.clientLid ?? null,
      conversationId,
      text: result.reply,
      providerMessageId: providerMessageId || '',
      sentBy: 'ai-gateway',
      sentByName: 'AI',
    });
    await recordGatewayAutoSend(channelNumberId, conversationId);
    return { sent: true, reason: 'sent' };
  } catch (err) {
    // safeErrorDetail is redacted; without it a production failure here is undiagnosable.
    console.error('[gateway-ai] error', gatewayLogRef(conversationId), safeErrorDetail(err));
    return held('error');
  }
}
