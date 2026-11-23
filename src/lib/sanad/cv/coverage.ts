/** Staff information only. Missing vocabulary must NEVER be used to add claims to a CV. */
import { computeAtsScore } from '../../cv-v2/ats-score';
import type { MasterCv, MasterSections } from './types';
import { distinctiveTerms, type JobBrief } from './job-brief';
import { selectedClauseIds, termHit, vocabularyHits } from './job-vocabulary';
import { selectionToCvV2 } from './selection-to-cv';
import { targetLanguage } from './tailor-code';

export function jobCoverage(master: MasterCv, sections: MasterSections, brief: JobBrief):
  { matched: string[]; missing: string[]; pct: number; ats: number } {
  const byId = new Map(master.clauses.map(c => [c.id, c.text]));
  const texts = selectedClauseIds(sections).map(id => {
    const text = byId.get(id);
    if (text === undefined) throw new Error('Unknown master clause');
    return text;
  });
  // Match each clause independently; adjacent fields must not manufacture a phrase.
  const hits = texts.map(text => vocabularyHits(text, brief));
  const vocabulary = [...new Set([...brief.keywords.skillIds, ...brief.keywords.certificateIds,
    ...brief.keywords.roleTerms, ...distinctiveTerms(brief.title, '')])];
  const covered = new Set(hits.flatMap(h => [...h.skills, ...h.certificates, ...h.roles]));
  for (const term of distinctiveTerms(brief.title, '')) if (texts.some(text => termHit(text, term))) covered.add(term);
  const matched = vocabulary.filter(term => covered.has(term)), missing = vocabulary.filter(term => !covered.has(term));
  const { profile, document } = selectionToCvV2(master, sections, targetLanguage(master, brief));
  return { matched, missing, pct: vocabulary.length ? Math.round(matched.length / vocabulary.length * 100) : 100,
    ats: computeAtsScore(profile, document, { jd: { matched, missing } }).total };
}
