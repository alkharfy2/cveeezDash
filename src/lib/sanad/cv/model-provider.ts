import type { Firestore } from 'firebase-admin/firestore';
import { getSanadLlmProviders } from '../llm/providers';
import { SanadBudgetDenied, type SanadEnv, type SanadLlmProvider } from '../llm/types';

export interface PaidModelDeps { db: Firestore; env?: SanadEnv; providers?: readonly SanadLlmProvider[] }
/** Production uses the budgeted paid pool. Do not let provider error bodies reach boundary logging. */
export function paidModelProviders(deps: PaidModelDeps): SanadLlmProvider[] {
  return sanitizedProviders(deps.providers ?? getSanadLlmProviders(deps.env, { db: deps.db, pool: 'paid' }));
}
/** Caller must establish isFixtureMaster before using this public-data budget pool. */
export function fixtureModelProviders(deps: PaidModelDeps): SanadLlmProvider[] {
  return sanitizedProviders(deps.providers ?? getSanadLlmProviders(deps.env, { db: deps.db, pool: 'free' }));
}
function sanitizedProviders(providers: readonly SanadLlmProvider[]): SanadLlmProvider[] {
  return [...providers].map(p => ({
    ...p, async structured(req) {
      try { return await p.structured(req); }
      catch (error) { throw error instanceof SanadBudgetDenied ? new SanadBudgetDenied('reservation_denied') : new Error('provider_error'); }
    },
  }));
}
