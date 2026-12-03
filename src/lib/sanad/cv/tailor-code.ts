/** Deterministic copy-only selection. Never creates or edits a clause.
 * Language: English post -> en; Arabic -> ar for ar/mixed masters, otherwise en;
 * mixed post -> master's language, with mixed masters falling back to en.
 * Source experience order is immutable. Recency (end, then start, source index on ties)
 * controls caps (6 for newest two, 3 otherwise) and oldest-first one-bullet page trims.
 * Stable weighted relevance: vocab ids x3, role aliases x2, distinctive terms x1.
 * Headline uses role aliases/title tokens only; ties prefer the original, then recency.
 * Summary cap 3, skills cap 20, courses and activities cap 8. Certifications have no cap.
 * Physical page fit requires rendering: I-T4 calls trimForPages once per over-limit render,
 * using maxPagesFor(years, master, nowMs) from render-master; no text-size page estimate.
 */
import { createHash } from 'node:crypto';
import type { MasterCv, MasterSections } from './types';
import { canonical, validateMaster } from './master';
import { distinctiveTerms, type JobBrief } from './job-brief';
import { clauseRelevance, selectedClauseIds, termHit } from './job-vocabulary';
import { extractCertificateMentions } from '../jobs/requirements-extract';
import type { GeneratedPieces } from './model-piece';
import { clauseNeedsTranslation } from './clause-language';

export interface TailoredSelection {
  generated?: GeneratedPieces;
  masterVersion: number; masterHash: string; briefTextHash: string; lang: 'ar' | 'en'; sections: MasterSections;
  dropped: { clauseId: string; reason: 'page_budget' | 'cap' }[];
  needsTranslation: string[]; relevance: Record<string, number>; hash: string;
  /** Derived render hint: a certificate explicitly named by this job exists in the CV. */
  certificationsBeforeEducation?: boolean;
  /** Retain the caller's approved experience figure for the later physical page gate. */
  years?: number | null;
}
export function targetLanguage(master: MasterCv, brief: JobBrief): 'ar' | 'en' {
  return brief.language === 'en' ? 'en' : brief.language === 'ar'
    ? master.lang === 'en' ? 'en' : 'ar' : master.lang === 'ar' ? 'ar' : 'en';
}
/** Most recent first without changing the experience array. Missing dates keep source order last. */
export function experienceRecency(sections: MasterSections): string[] {
  return sections.experiences.map((x, index) => ({ x, index })).sort((a, b) => {
    const end = (x: typeof a.x) => x.end === 'present' ? '9999-99' : x.end ?? x.start ?? '';
    return end(b.x).localeCompare(end(a.x)) || (b.x.start ?? '').localeCompare(a.x.start ?? '') || a.index - b.index;
  }).map(({ x }) => x.id);
}
export function refreshSelection(selection: TailoredSelection, master: MasterCv): TailoredSelection {
  const ids = new Set(selectedClauseIds(selection.sections));
  selection.needsTranslation = master.clauses.filter(c => ids.has(c.id) && clauseNeedsTranslation(c, selection.lang)).map(c => c.id);
  const g = selection.generated;
  const used = g ? { summary: g.summary?.ok ? g.summary : null,
    bullets: Object.fromEntries(Object.entries(g.bullets).filter(([id, p]) => ids.has(id) && p.ok)), whyMe: g.whyMe?.ok ? g.whyMe : null } : null;
  const generated = used && (used.summary || Object.keys(used.bullets).length || used.whyMe) ? { promptVersion: g!.promptVersion, ...used } : null;
  selection.hash = createHash('sha256').update(canonical({ sections: selection.sections, lang: selection.lang,
    masterHash: selection.masterHash, briefTextHash: selection.briefTextHash, ...(generated ? { generated } : {}) })).digest('hex');
  return selection;
}
export function tailorFromMaster(master: MasterCv, brief: JobBrief, opts: { years: number | null }): TailoredSelection {
  if (validateMaster(master).length) throw new Error('Invalid master');
  const sections = structuredClone(master.sections), relevance = Object.fromEntries(master.clauses.map(c => [c.id, clauseRelevance(c.text, brief)]));
  sections.activities ??= [];
  const selection: TailoredSelection = { masterVersion: master.version, masterHash: master.hash, briefTextHash: brief.textHash,
    lang: targetLanguage(master, brief), sections, dropped: [], needsTranslation: [], relevance, hash: '', years: opts.years,
    certificationsBeforeEducation: master.sections.certifications.some(x => extractCertificateMentions(
      master.clauses.find(c => c.id === x.name)!.text).some(id => brief.keywords.certificateIds.includes(id))) };
  const byId = new Map(master.clauses.map(c => [c.id, c]));
  const recency = experienceRecency(sections), recent = new Set(recency.slice(0, 2));
  const titleTerms = distinctiveTerms(brief.title, '');
  const headlineScore = (id: string) => {
    const text = byId.get(id)!.text;
    return brief.keywords.roleTerms.filter(t => termHit(text, t)).length * 2 + titleTerms.filter(t => termHit(text, t)).length;
  };
  const titles = [...(sections.headline ? [sections.headline] : []),
    ...recency.map(id => sections.experiences.find(x => x.id === id)!.title)];
  sections.headline = titles.sort((a, b) => headlineScore(b) - headlineScore(a))[0] ?? null;
  const rank = (ids: string[]) => ids.sort((a, b) => relevance[b] - relevance[a]);
  const cap = (ids: string[], max: number) => {
    selection.dropped.push(...ids.slice(max).map(clauseId => ({ clauseId, reason: 'cap' as const })));
    return ids.slice(0, max);
  };
  sections.summary = cap(rank(sections.summary), 3);
  for (const exp of sections.experiences) exp.bullets = cap(rank(exp.bullets), recent.has(exp.id) ? 6 : 3);
  // Matched first, preserving source order within both groups (not score-sorted).
  const matchedFirst = <T>(items: T[], ids: (item: T) => (string | null)[]) => items.sort((a, b) =>
    Number(ids(b).some(id => id && relevance[id] > 0)) - Number(ids(a).some(id => id && relevance[id] > 0)));
  sections.skills = cap(matchedFirst(sections.skills, id => [id]), 20);
  sections.certifications = matchedFirst(sections.certifications, x => [x.name, x.issuer, x.date]);
  sections.courses = matchedFirst(sections.courses, x => [x.name, x.provider, x.date]);
  for (const course of sections.courses.slice(8)) for (const id of [course.name, course.provider, course.date])
    if (id) selection.dropped.push({ clauseId: id, reason: 'cap' });
  sections.courses = sections.courses.slice(0, 8);
  sections.activities = matchedFirst(sections.activities, x => [x.name, x.organization, x.date]);
  for (const activity of sections.activities.slice(8)) for (const id of [activity.name, activity.organization, activity.date])
    if (id) selection.dropped.push({ clauseId: id, reason: 'cap' });
  sections.activities = sections.activities.slice(0, 8);
  return refreshSelection(selection, master);
}
export function trimForPages(selection: TailoredSelection, master: MasterCv, overBy: 'one_step'): TailoredSelection {
  if (selection.masterHash !== master.hash || selection.masterVersion !== master.version) throw new Error('Stale selection');
  const next = structuredClone(selection);
  for (const id of experienceRecency(next.sections).reverse()) {
    const exp = next.sections.experiences.find(x => x.id === id)!;
    if (exp.bullets.length <= 1) continue;
    // On a tie remove the later source bullet, retaining the earlier one.
    const victim = exp.bullets.reduce((a, b) => next.relevance[a] < next.relevance[b] ? a : b);
    exp.bullets = exp.bullets.filter(id => id !== victim);
    next.dropped.push({ clauseId: victim, reason: 'page_budget' });
    break;
  }
  void overBy;
  return refreshSelection(next, master);
}
