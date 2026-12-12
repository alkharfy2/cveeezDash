import type { SanadStructuredRequest } from '../sanad/llm/types';
/** Explicit clean verdict for synthetic translation fixtures in suites testing other behaviours. */
export function syntheticFidelityVerdicts(req: SanadStructuredRequest<unknown>) {
  if (req.label !== 'sanad.cv-translation-fidelity') return null;
  const input = JSON.parse(req.user) as { clauses: { clauseId: string }[] };
  return { clauses: input.clauses.map(c => ({ clauseId: c.clauseId, claimsAdded: false, claimsOmitted: false, numericFactsChanged: false })) };
}
