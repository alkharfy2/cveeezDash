import type { Firestore } from 'firebase-admin/firestore';
import { getSanadLlmProviders } from '../llm/providers';
import { SanadBudgetDenied, type SanadEnv, type SanadLlmProvider } from '../llm/types';

/** Keep the real capped paid pool. The ledger has no per-label field; provider requests do. */
export function qaProviders(db: Firestore, env: SanadEnv, observe?: (model: string, json: unknown) => void,
  failure?: (code: string | null) => void): SanadLlmProvider[] {
  return getSanadLlmProviders(env, { db, pool: 'paid' }).map(p => ({ ...p,
    async structured(req) {
      observe?.(p.model, null);
      try {
        const answer = await p.structured({ ...req, label: `sanad.qa.${req.label}` });
        failure?.(!answer ? 'unavailable' : !answer.noAnswer && req.schema.safeParse(answer.json).success ? null : 'invalid_output');
        if (answer && !answer.noAnswer) observe?.(p.model, answer.json);
        return answer;
      } catch (error) {
        failure?.(error instanceof SanadBudgetDenied && error.reason !== 'store_error' ? 'budget_exhausted' : 'unavailable');
        throw error;
      }
    },
  }));
}
