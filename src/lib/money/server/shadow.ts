import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '../../firebase-admin';
import { buildAllocationId, safeId, type Allocation, type MoneyEvent, type PaymentEvidence } from '../ledger';

export interface ShadowDependencies {
  create: (collection: string, id: string, data: unknown) => Promise<unknown>;
  health: (day: string) => Promise<unknown>;
  warn: (error: unknown) => void;
  timeoutMs?: number;
}
export function createShadowWriter(deps: ShadowDependencies) {
  function reportFailure(error: unknown): void {
    try { deps.warn(error); } catch { /* best effort */ }
    // Health telemetry has its own bound and never delays the caller.
    let healthTimer: ReturnType<typeof setTimeout> | undefined;
    void Promise.race([
      Promise.resolve().then(() => deps.health(new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }))),
      new Promise((_, reject) => { healthTimer = setTimeout(() => reject(new Error('Health timeout')), 1500); }),
    ]).catch(() => {}).finally(() => { if (healthTimer) clearTimeout(healthTimer); });
  }

  async function write(collection: string, id: string, data: unknown): Promise<'created' | 'exists' | 'error'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(() => deps.create(collection, safeId(id), data)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Ledger timeout')), deps.timeoutMs ?? 1500); }),
      ]);
      return 'created';
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (code === 6 || code === '6' || code === 'already-exists' || code === 'ALREADY_EXISTS') return 'exists';
      reportFailure(error);
      return 'error';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return {
    reportFailure,
    recordEvidence: async (e: PaymentEvidence): Promise<void> => { await write('payment_evidence', e.id, e); },
    recordMoneyEvent: (e: MoneyEvent) => write('money_events', e.id, e),
    recordAllocation: async (a: Allocation): Promise<void> => {
      try { await write('money_allocations', buildAllocationId(a), a); } catch (error) { reportFailure(error); }
    },
  };
}
export function shadowForDb(db: () => Firestore = getAdminDb) {
  return createShadowWriter({
    create: (collection, id, data) => db().collection(collection).doc(id).create(data as FirebaseFirestore.DocumentData),
    health: day => db().collection('ledger_health').doc(day).set({ failures: FieldValue.increment(1) }, { merge: true }),
    warn: error => console.warn('[money-ledger] shadow write failed', error),
  });
}
export const { recordEvidence, recordMoneyEvent, recordAllocation, reportFailure: reportShadowFailure } = shadowForDb();
