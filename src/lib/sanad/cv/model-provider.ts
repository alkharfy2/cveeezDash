import type { Firestore } from 'firebase-admin/firestore';
import { getSanadLlmProviders } from '../llm/providers';
import { SanadProviderHttpError, SanadProviderParseError } from '../llm/providers/http';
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
      catch (error) {
        if (error instanceof SanadBudgetDenied) throw new SanadBudgetDenied('reservation_denied');
        if (error instanceof SanadProviderParseError) throw new SanadProviderParseError();
        if (error instanceof SanadProviderHttpError && Number.isInteger(error.status) && error.status >= 100 && error.status <= 599) {
          throw new SanadProviderHttpError(error.status);
        }
        // The transport currently uses plain Errors for these fixed failure categories.
        if (error instanceof Error && error.message === 'Sanad provider timeout') throw new Error('Sanad provider timeout');
        if (error instanceof Error && error.message === 'Sanad provider request failed') throw new Error('Sanad provider request failed');
        throw new Error('provider_error');
      }
    },
  }));
}
