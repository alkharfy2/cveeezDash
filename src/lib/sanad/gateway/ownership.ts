import { createHash } from 'node:crypto';
import { routingIntent } from '../funnel/grammar';
import type { SanadGatewayGate } from './config';
export type SanadOwnerReason = 'new_after_go_live' | 'inventory_known' | 'before_go_live' | 'ad_lead' | 'cv_first_message' |
  'media_first' | 'moderator_transfer' | 'human_reply' | 'handoff' | 'returned' | 'activated' | 'send_denied' | 'worker_failed' | 'action_rollback';
export interface GatewaySanadField {
  owner: 'sanad' | 'human'; reason: SanadOwnerReason; detail?: string; decidedBy: string;
  sinceMs: number; seq: number; protected: boolean; lastSendTextHash?: string; lastSendAtMs?: number;
  convId?: string; stage?: string; stopped?: boolean; stopRequestedAtMs?: number; erasureRequestedAtMs?: number;
  stopInboundAtMs?: number; erasureInboundAtMs?: number; erasureInputSeq?: number;
  handoff?: { reason: string; priority: 'normal' | 'high'; atMs: number; status: 'pending' | 'routed'; route?: 'moderator' | 'sales_ai' | 'queue' };
}
/** Shared campaign/follow-up suppression, including after ownership returns to sales. */
export function isSanadExcluded(conv: { sanad?: unknown } | null | undefined): boolean {
  const sanad = conv?.sanad as Partial<GatewaySanadField> | undefined;
  return sanad?.owner === 'sanad' || sanad?.stopped === true;
}
export function decideNewConversationOwner(input: {
  gate: SanadGatewayGate; aliasKnown: boolean; adLead: boolean; firstKind: 'text' | 'media';
  firstText: string; messageAtMs: number; nowMs: number;
}): GatewaySanadField | null {
  const { gate, aliasKnown, adLead, firstKind, firstText, messageAtMs, nowMs } = input;
  if (gate.routing !== 'live') return null;
  const human = (reason: SanadOwnerReason, detail?: string): GatewaySanadField => ({
    owner: 'human', reason, ...(detail ? { detail } : {}), decidedBy: 'system', sinceMs: nowMs, seq: 1, protected: false,
  });
  if (adLead) return human('ad_lead');
  if (aliasKnown) return human('inventory_known');
  if (gate.goLiveAtMs !== null && messageAtMs < gate.goLiveAtMs) return human('before_go_live');
  if (firstKind === 'media') return human('media_first');
  const intent = routingIntent(firstText);
  if (intent && ['cv', 'no_cv', 'price', 'both', 'mixed'].includes(intent)) return human('cv_first_message', intent);
  return { owner: 'sanad', reason: 'new_after_go_live', decidedBy: 'system', sinceMs: nowMs, seq: 1, protected: true };
}
export function flipToHuman(existing: GatewaySanadField, input: {
  reason: SanadOwnerReason; decidedBy: string; nowMs: number; detail?: string;
}): GatewaySanadField {
  const { detail: _detail, ...rest } = existing;
  return { ...rest, ...(input.detail !== undefined ? { detail: input.detail } : {}), owner: 'human', reason: input.reason, decidedBy: input.decidedBy,
    sinceMs: input.nowMs, seq: existing.seq + 1, protected: existing.protected || existing.owner === 'sanad' };
}
export function textHash(text: string): string { return createHash('sha256').update(text.trim()).digest('hex').slice(0, 16); }
export function isSanadEcho(existing: GatewaySanadField, text: string, tsMs: number): boolean {
  return existing.lastSendTextHash === textHash(text) && typeof existing.lastSendAtMs === 'number'
    && Math.abs(tsMs - existing.lastSendAtMs) <= 120_000;
}
