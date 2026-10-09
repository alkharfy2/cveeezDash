import type { Firestore } from 'firebase-admin/firestore';
import { buildEvidenceId, buildMoneyEventId, providerOf, type Provider } from '../ledger';
import { shadowForDb } from './shadow';

export interface ReceiptInput {
  source: string;
  sourceId: string;
  amount: number;
  allocatedAmount?: number;
  target?: { type: 'task' | 'order'; id: string };
  actor: string;
  provider?: Provider;
  method?: unknown;
  account?: string;
  currency?: string;
  reference?: string | null;
  at?: Date;
  payload?: unknown;
  reversal?: boolean;
  operationId?: string;
}
// Keep construction and SDK access inside the safety boundary as well.
export async function shadowReceipt(db: Firestore, input: ReceiptInput): Promise<void> {
  try {
    const writer = shadowForDb(() => db);
    const provider = input.provider || providerOf(input.method);
    const currency = input.currency || 'EGP';
    const reference = input.reference || null;
    const recordedAt = input.at || new Date();
    const id = buildEvidenceId(input.source, input.sourceId);
    const eventId = buildMoneyEventId(provider, input.account || 'default', currency, reference, id);
    // Parallel writes impose one 1500ms budget on a receipt's hot path.
    await Promise.all([
      writer.recordEvidence({ id, provider, rawAmount: input.amount, currency, reference, recordedAt, payload: input.payload ?? null }),
      writer.recordMoneyEvent({ id: eventId, evidenceId: id, provider, amount: input.amount, currency, reference, recordedAt }),
      ...(input.target && input.allocatedAmount !== 0 ? [writer.recordAllocation({ eventId, target: input.target, amount: input.allocatedAmount ?? input.amount, allocatedAt: recordedAt, allocatedBy: input.actor, ...(input.reversal ? { reversal: true } : {}), ...(input.operationId ? { operationId: input.operationId } : {}) })] : []),
    ]);
  } catch (error) { shadowForDb(() => db).reportFailure(error); }
}
