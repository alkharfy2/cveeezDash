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
import type { GatewayBrand } from '../types/gateway';

export const HUMAN_REPLY_COOLDOWN_MS = 15 * 60_000;
type Conversation = Record<string, unknown>;
function millis(value: unknown): number {
  if (typeof value === 'number') return value;
  return (value as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
}
export function conversationAiPermission(conversation: Conversation, nowMs: number): { allowed: boolean; reason?: string } {
  if (conversation.aiPaused === true) return { allowed: false, reason: 'ai_paused' };
  if (conversation.optedOut === true) return { allowed: false, reason: 'opted_out' };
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
}, deps?: Partial<AiReplyDependencies>): Promise<{ allowed: boolean; reason?: string }> {
  const line = aiPolicyLine(params);
  if (line === 'promptmaster') return { allowed: false, reason: 'line_suggestion_only' };
  if (process.env.AI_GATE_MODE === 'off') return { allowed: true };
  const local = conversationAiPermission(params.conversation, params.nowMs);
  if (!local.allowed) return local;
  const lineId = aiPolicyLine(params);
  if (!lineId) {
    // TODO: verify in code: which official policy should new gateway brands use?
    return { allowed: false, reason: 'brand_policy_unmapped' };
  }
  try {
    const policy = deps?.canAiTakeOver || (await import('./ai-policy')).canAiTakeOver;
    const decision = await policy(lineId, params.nowMs, params.brand || lineId);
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
    } catch (error) { console.error('[ai-policy-gate] handback failed', error); }
  }
  return decision;
}
