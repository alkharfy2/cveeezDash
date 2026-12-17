import type { MasterCv } from './types';
import { experienceRecency } from './tailor-code';
import { normalizeDigits, normalizeLoose } from '../../funnel/arabic';
import { numberWords } from './suggest';
import { linkedinUrl } from './linkedin';

export const INTERVIEW_CAP = 10;
export type GapKind = 'contact' | 'headline' | 'dates' | 'tasks' | 'education' | 'graduation_project'
  | 'training' | 'courses' | 'languages' | 'skills' | 'projects' | 'summary' | 'name' | 'linkedin';
export interface MasterGap { kind: GapKind; itemId?: string; label?: string; suggestion?: boolean }
export interface GapContext { years: number | null; freshGrad: boolean }
export const gapKey = (gap: MasterGap): string => `${gap.kind}:${gap.itemId ?? (gap.kind === 'contact' ? gap.label : '') ?? ''}${gap.suggestion ? ':suggestion' : ''}`;
const yearsWords = new Set(normalizeLoose('years year yrs سنة سنين سنوات عام أعوام').split(' '));
function summaryHasDuration(text: string, years: number): boolean {
  const tokens = normalizeDigits(text).match(/\d+(?:[.,٫]\d+)?|[\p{L}\p{M}]+|\+/gu) ?? [];
  const counts = new Set([String(years), String(Math.floor(years))]);
  const number = (token?: string) => !!token && (counts.has(token.replace(/[,٫]/gu, '.')) || numberWords.has(normalizeLoose(token)));
  return tokens.some((token, i) => yearsWords.has(normalizeLoose(token))
    && (number(tokens[i - 1]) || number(tokens[i + 1]) || tokens[i - 1] === '+'));
}
export function masterGaps(master: MasterCv, context: GapContext): MasterGap[] {
  const s = master.sections, gaps: MasterGap[] = [];
  const fresh = context.freshGrad || context.years !== null && context.years < 1 || !s.experiences.length;
  // The label names the one missing field; the phone is never taken from the WhatsApp number (owner rule).
  if (!s.contact.email || !s.contact.phone) gaps.push({ kind: 'contact', ...(s.contact.email ? { label: 'phone' } : s.contact.phone ? { label: 'email' } : {}) });
  if (!s.headline) gaps.push({ kind: 'headline' });
  // Ask about discarded credentials even if the other list is populated.
  const lostCredential = !s.certifications.length && master.source.droppedKinds?.includes('cert_name')
    || !s.courses.length && master.source.droppedKinds?.includes('course_name');
  if (lostCredential) gaps.push({ kind: 'courses' });
  const jobs = experienceRecency(s).slice(0, 3).map(id => s.experiences.find(x => x.id === id)!);
  const jobGap = (kind: 'dates' | 'tasks', x: typeof jobs[number]): MasterGap => ({ kind, itemId: x.id,
    label: [x.title, x.company].flatMap(id => master.clauses.find(c => c.id === id)?.text ?? []).join(' — ') });
  for (const x of jobs) if (!x.dates) gaps.push(jobGap('dates', x));
  for (const x of jobs) if (x.bullets.length < 2) gaps.push(jobGap('tasks', x));
  if (!s.education.length) gaps.push({ kind: 'education' });
  if (fresh && !s.projects.length) gaps.push({ kind: 'graduation_project' });
  if (fresh) gaps.push({ kind: 'training' });
  if (!lostCredential && !s.courses.length && !s.certifications.length) gaps.push({ kind: 'courses' });
  if (!s.languages.length) gaps.push({ kind: 'languages' });
  if (s.skills.length < 5) gaps.push({ kind: 'skills' });
  const engineer = master.clauses.some(c => ['headline', 'exp_title', 'edu_field', 'edu_degree'].includes(c.kind)
    && /engineer|engineering|مهندس|هندس/iu.test(c.text));
  if (!fresh && engineer && !s.projects.length) gaps.push({ kind: 'projects' });
  // #108: employers look the candidate up; a CV without a LinkedIn link asks for one (skippable).
  if (s.contact.links.length < 4 && !s.contact.links.some(id => linkedinUrl(master.clauses.find(c => c.id === id)?.text ?? '')))
    gaps.push({ kind: 'linkedin' });
  if (!s.summary.length) gaps.push({ kind: 'summary', suggestion: true });
  else if (context.years !== null && Number.isFinite(context.years) && context.years >= 1
    && !s.summary.some(id => summaryHasDuration(master.clauses.find(c => c.id === id)?.text ?? '', context.years!)))
    gaps.push({ kind: 'summary', suggestion: true, label: 'years' });
  return gaps.slice(0, INTERVIEW_CAP);
}
export function missingCore(master: MasterCv): string[] {
  const s = master.sections;
  return [!s.name && 'name', !s.headline && 'headline', !s.contact.email && !s.contact.phone && 'contact',
    !s.summary.length && 'summary', !s.experiences.length && !s.education.length && 'education',
    s.skills.length < 3 && 'skills'].filter((x): x is string => !!x);
}
/** The prefix is code-owned; only the answer after it is evidence for new facts. */
export function interviewInstruction(gap: MasterGap): string {
  const sections: Record<GapKind, string> = { contact: 'contact.email / contact.phone', headline: 'headline',
    dates: `experiences.${gap.itemId}.dates`, tasks: `experiences.${gap.itemId}.bullets`, education: 'education',
    graduation_project: 'projects', training: 'experiences', courses: 'courses / certifications',
    languages: 'languages', skills: 'skills', projects: 'projects', summary: 'summary', name: 'name', linkedin: 'contact.links' };
  return `SANAD_INTERVIEW add only to ${sections[gap.kind]}`;
}
