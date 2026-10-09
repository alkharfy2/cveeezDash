import { createHash } from 'node:crypto';

export type Provider = 'vodafone' | 'instapay' | 'bank' | 'kashier' | 'manual' | 'system';
export type EvidenceId = string;
export type MoneyEventId = string;
export interface PaymentEvidence {
  id: EvidenceId;
  provider: Provider;
  rawAmount: number;
  currency: string;
  reference: string | null;
  recordedAt: Date;
  payload: unknown;
}
export interface MoneyEvent {
  id: MoneyEventId;
  evidenceId: EvidenceId;
  provider: Provider;
  amount: number;
  currency: string;
  reference: string | null;
  recordedAt: Date;
  originalEventId?: MoneyEventId;
}
export interface Allocation {
  eventId: MoneyEventId;
  target: { type: 'task' | 'order'; id: string };
  amount: number;
  allocatedAt: Date;
  allocatedBy: string;
  reversal?: boolean;
  operationId?: string;
}
export const LEDGER_START = new Date('2026-10-01T00:00:00Z');
export function safeId(value: string): string {
  return value && !value.includes('/') && value !== '.' && value !== '..' && !/^__.*__$/.test(value) && Buffer.byteLength(value, 'utf8') <= 1500
    ? value : createHash('sha256').update(value).digest('hex');
}
export function buildEvidenceId(type: string, sourceId: string, index?: number): EvidenceId {
  return safeId(type + '_' + sourceId + (index === undefined ? '' : '_' + index));
}
export function buildMoneyEventId(provider: Provider, account: string, currency: string, reference: string | null, evidenceId: EvidenceId): MoneyEventId {
  return reference ? createHash('sha256').update(JSON.stringify([provider, account, currency, reference])).digest('hex') : safeId('event_' + evidenceId);
}
export function buildAllocationId(a: Allocation): string {
  return createHash('sha256').update(JSON.stringify([a.eventId, a.target.type, a.target.id, a.operationId || 'initial', !!a.reversal])).digest('hex');
}
export function validateAllocationSum(eventAmount: number, allocations: Allocation[]): boolean {
  return Number.isFinite(eventAmount) && allocations.every(a => Number.isFinite(a.amount)) && allocations.reduce((sum, a) => sum + Math.abs(a.amount), 0) <= Math.abs(eventAmount) + 1e-9;
}
export function createRefundEvent(original: MoneyEvent, amount: number): MoneyEvent {
  if (!Number.isFinite(amount) || amount <= 0 || amount > Math.abs(original.amount)) throw new Error('Invalid refund amount');
  return { ...original, id: buildEvidenceId('refund', original.id + '_' + amount), amount: -amount, originalEventId: original.id };
}
export function providerOf(value: unknown): Provider {
  const s = String(value || '').toLowerCase();
  return s.includes('kashier') ? 'kashier' : s.includes('insta') ? 'instapay' : s.includes('vodafone') ? 'vodafone' : s.includes('bank') ? 'bank' : 'manual';
}
