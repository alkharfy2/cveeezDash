import { evaluateSuppression, recipientSuppression } from '../gateway/suppression';
import { GATEWAY_BRAND_SEEDS } from '../brands/registry';
import type { canAiTakeOver } from './ai-policy';
import type { Firestore } from 'firebase-admin/firestore';
import type { assignConversation } from './assign';

export interface AiReplyDependencies {
  canAiTakeOver: typeof canAiTakeOver;
  getAdminDb: () => Firestore;
  assignConversation: typeof assignConversation;
}
import type { OfficialLineId } from './official-line';
import { resolveBrand } from '../gateway/brands';
import { pipelineStage, CLASSIFIED_SOURCES, type StageableConversation } from './pipeline-stage';
import type { GatewayBrand } from '../types/gateway';

export const HUMAN_REPLY_COOLDOWN_MS = 15 * 60_000;
type Conversation = Record<string, unknown>;
function millis(value: unknown): number {
  if (typeof value === 'number') return value;
  return (value as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
}
/**
 * A moderator's «التصنيف» (stage-write.ts) that is still in force — the migration's old `thinking` values carry no
 * source and do not count, and a registered sale beats any earlier classification (pipeline-stage.ts), so a buyer is
 * never held to the «في محادثة» / «بيفكر» they had before paying.
 */
function moderatorStage(conversation: Conversation): string | null {
  if (!CLASSIFIED_SOURCES.includes(String(conversation.stageSource)) || typeof conversation.stageOverride !== 'string') return null;
  return pipelineStage(conversation as StageableConversation) === conversation.stageOverride ? conversation.stageOverride : null;
}
export const SOLD_AI_SILENCE_DAYS = 30;
/**
 * Messages the AI starts by itself (timed follow-ups, post-sale nudges, cross-sell). Owner decision Oct-11 2026:
 * a customer a moderator classified is handled by that classification — «في محادثة» by the moderator, «بيفكر» by the
 * ready-made reminders (stage-follow-up.ts), «خسران» goes to the exclusion audience — and a buyer hears nothing
 * automated for 30 days. `ownerLockedAt` is also restamped on a transfer, which only lengthens the silence.
 */
export function proactiveAiPermission(conversation: Conversation, nowMs: number): { allowed: boolean; reason?: string } {
  const stage = moderatorStage(conversation);
  if (stage === 'in_conversation' || stage === 'thinking' || stage === 'lost') return { allowed: false, reason: 'classified_' + stage };
  const tags = Array.isArray(conversation.tags) ? conversation.tags : [];
  if (conversation.ownerLocked === true || tags.includes('purchased') || tags.includes('completed')) {
    const soldAt = millis(conversation.ownerLockedAt);
    if (!soldAt || nowMs - soldAt < SOLD_AI_SILENCE_DAYS * 86_400_000) return { allowed: false, reason: 'bought_within_30_days' };
  }
  return { allowed: true };
}
export function conversationAiPermission(conversation: Conversation, nowMs: number): { allowed: boolean; reason?: string } {
  if (conversation.aiPaused === true) return { allowed: false, reason: 'ai_paused' };
  if (evaluateSuppression(conversation).suppressed) return { allowed: false, reason: 'opted_out' };
  // «في محادثة» = the moderator is talking to this customer: the AI never answers in their place (owner, Oct-11).
  if (moderatorStage(conversation) === 'in_conversation') return { allowed: false, reason: 'moderator_in_conversation' };
  const lastHuman = Math.max(millis(conversation.lastHumanReplyAt), millis(conversation.episodeFirstHumanReplyAt));
  if (lastHuman > 0 && nowMs - lastHuman < HUMAN_REPLY_COOLDOWN_MS) return { allowed: false, reason: 'human_replied_recently' };
  return { allowed: true };
}
/** Gateway seeds map cveeez/promptmaster to the corresponding official policy. Unknown brands fail closed. */
export function aiPolicyLine(params: { lineId?: OfficialLineId; brand?: string; runtimeBrands?: GatewayBrand[] }): OfficialLineId | null {
  if (params.lineId) return params.lineId;
  const line = resolveBrand(params.brand || 'unknown', params.runtimeBrands).officialChannel;
  return line === 'cveeez' || line === 'promptmaster' ? line : null;
}
async function decideAiAutoReply(params: {
  lineId?: OfficialLineId;
  brand?: string;
  conversation: Conversation;
  nowMs: number;
  runtimeBrands?: GatewayBrand[];
  conversationId?: string;
  collection?: string;
  anyHour?: boolean;
}, deps?: Partial<AiReplyDependencies>): Promise<{ allowed: boolean; reason?: string }> {
  const line = aiPolicyLine(params);
  if (line === 'promptmaster') return { allowed: false, reason: 'line_suggestion_only' };
  try {
    // Metadata-only callers have no recipient to address; actual sends always supply its id/phone.
    const suppression = params.conversationId || params.conversation.clientPhone
      ? await recipientSuppression({ collection: params.collection, conversationId: params.conversationId,
        to: String(params.conversation.clientPhone ?? ''), db: deps?.getAdminDb?.() })
      : evaluateSuppression(params.conversation);
    if (suppression.suppressed) return { allowed: false, reason: 'opted_out' };
  } catch { return { allowed: false, reason: 'suppression_unavailable' }; }
  // The Sanad window exception always requires the full policy, even in legacy rollout mode.
  if (!params.anyHour && process.env.AI_GATE_MODE === 'off') return { allowed: true };
  const local = conversationAiPermission(params.conversation, params.nowMs);
  if (!local.allowed) return local;
  const registered = GATEWAY_BRAND_SEEDS.some(b => b.id === params.brand) || params.runtimeBrands?.some(b => b.id === params.brand);
  // Registered gateway brands share the night/global switch policy; presence still checks THIS brand.
  const lineId = aiPolicyLine(params) || (registered ? 'cveeez' : null);
  if (!lineId) return { allowed: false, reason: 'brand_policy_unmapped' };
  try {
    const policy = deps?.canAiTakeOver || (await import('./ai-policy')).canAiTakeOver;
    const decision = await policy(lineId, params.nowMs, params.brand || lineId, params.anyHour ? { anyHour: true } : undefined);
    return { allowed: decision.ok, reason: decision.reason };
  } catch {
    return { allowed: false, reason: 'policy_unavailable' };
  }
}

// A conversation snapshot is shared by all send checks for one incoming message.
const handedBack = new WeakSet<Conversation>();
export async function canAiAutoReply(params: Parameters<typeof decideAiAutoReply>[0], deps?: Partial<AiReplyDependencies>): Promise<{ allowed: boolean; reason?: string }> {
  const decision = await decideAiAutoReply(params, deps);
  const c = params.conversation;
  if (!decision.allowed && (c.assignedToAi === true || c.assignedModerator === 'AI') && !handedBack.has(c)) {
    handedBack.add(c);
    try {
      const getAdminDb = deps?.getAdminDb || (await import('../firebase-admin')).getAdminDb;
      const assignConversation = deps?.assignConversation || (await import('./assign')).assignConversation;
      const { Timestamp } = await import('firebase-admin/firestore');
      const db = getAdminDb();
      const collection = params.collection || (aiPolicyLine(params) === 'promptmaster' ? 'sales_whatsapp_conversations' : 'whatsapp_conversations');
      const conversationId = params.conversationId || String(c.id || '');
      if (!conversationId) throw new Error('AI handback requires conversationId');
      const brand = params.brand || aiPolicyLine(params) || 'cveeez';
      const roster = deps?.assignConversation ? undefined
        : await (await import('./assign')).readAssignmentRoster(db, brand, params.nowMs);
      const result = await db.runTransaction(async tx => {
        const result = await assignConversation(db, {
          collection, conversationId, to: 'AUTO', brand, roster, reason: 'ai_handback', transaction: tx,
          guard: current => current.assignedToAi === true || current.assignedModerator === 'AI',
        });
        if (result.changed) tx.update(db.collection(collection).doc(conversationId), {
          ...result.ownershipFields,
          needsCoverage: false, coverageSince: null, coveredBy: [], updatedAt: Timestamp.now(),
        });
        return result;
      });
      if (!result.changed && result.reason !== 'precondition_failed' && result.reason !== 'not_found') {
        await db.runTransaction(async tx => {
          const ref = db.collection(collection).doc(conversationId);
          const snap = await tx.get(ref);
          const current = snap.data();
          if (current && (current.assignedToAi === true || current.assignedModerator === 'AI')) {
            tx.update(ref, { needsCoverage: true, coverageSince: current.coverageSince || Timestamp.now() });
          }
        });
      }
    } catch { console.error('[ai-policy-gate] handback_failed'); }
  }
  return decision;
}
