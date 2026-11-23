/** Shared, code-only vocabulary matching for ranking and staff coverage. */
import { extractSkills, extractCertificateMentions } from '../jobs/requirements-extract';
import type { JobBrief } from './job-brief';
import { normalizeVerbatim } from './verbatim';
import { clauseSlots } from './structure';
import type { MasterSections } from './types';

export const selectedClauseIds = (sections: MasterSections): string[] =>
  [...new Set(clauseSlots(structuredClone(sections)).flatMap(slot => slot.ids))];
export function termHit(text: string, term: string): boolean {
  const needle = normalizeVerbatim(term);
  return !!needle && ` ${normalizeVerbatim(text)} `.includes(` ${needle} `);
}
export function vocabularyHits(text: string, brief: JobBrief) {
  // Run the existing vocab extractors after the I-T1 shared normalization too.
  const normalized = normalizeVerbatim(text), skills = extractSkills(normalized), certs = extractCertificateMentions(normalized);
  return { skills: brief.keywords.skillIds.filter(id => skills.includes(id as typeof skills[number])),
    certificates: brief.keywords.certificateIds.filter(id => certs.includes(id as typeof certs[number])),
    roles: brief.keywords.roleTerms.filter(term => termHit(normalized, term)),
    terms: brief.keywords.terms.filter(term => termHit(normalized, term)) };
}
export function clauseRelevance(text: string, brief: JobBrief): number {
  const hits = vocabularyHits(text, brief);
  return (hits.skills.length + hits.certificates.length) * 3 + hits.roles.length * 2 + hits.terms.length;
}
