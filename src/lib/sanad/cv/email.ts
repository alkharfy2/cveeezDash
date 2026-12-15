import { createHash } from 'node:crypto';
import type { MasterCv } from './types';
import type { TailoredSelection } from './tailor-code';
import type { JobBrief } from './job-brief';
import { clauseRelevance } from './job-vocabulary';
import { usableClause } from './clause-language';
export { usableClause } from './clause-language';
import { validateModelPiece } from './model-piece';
import { answerRequestedFields, hasPlaceholder, subjectSegments, type RequestedContext } from './requested';
import { composed, template, formatYears, wordCount, type Segment, type ComposedText, type ApprovedTranslations } from './segments';

export interface CompositionInput {
  master: MasterCv; selection: TailoredSelection; brief: JobBrief; years: number | null; variantSeed: string;
  /** I-T5 hook: only reviewed clause translations may enter here, with their source clause id. */
  approvedTranslations?: ApprovedTranslations;
}
export const compositionLanguage = (brief: JobBrief): 'ar' | 'en' => brief.language === 'ar' ? 'ar' : 'en';
export const phrasingVariant = (seed: string): number => createHash('sha256').update(seed).digest().readUInt32BE(0) % 3;
export function compositionParts(input: CompositionInput) {
  const { master, selection, brief, years, approvedTranslations } = input, lang = compositionLanguage(brief);
  const clause = (id: string | null) => {
    const c = master.clauses.find(c => c.id === id);
    return c ? usableClause(c, lang, approvedTranslations) : null;
  };
  const name = clause(selection.sections.name), phone = clause(selection.sections.contact.phone);
  const application: Segment[] = [template(`apply.${lang}.${phrasingVariant(input.variantSeed)}`), { kind: 'job', field: 'title', text: brief.title }];
  if (lang === 'en') application.push(template('position.en'));
  if (brief.employerName && !brief.confidential) application.push(template(`employer.${lang}`), { kind: 'job', field: 'employer', text: brief.employerName });
  application.push(template('punct.end'));
  const headline = clause(selection.sections.headline), identity: Segment[] = [];
  const whyMe = selection.generated?.whyMe;
  if (whyMe?.ok && validateModelPiece(whyMe, { master, selection, brief, lang, kind: 'whyMe', approvedTranslations }).ok) {
    identity.push({ kind: 'model', text: whyMe.text, cites: whyMe.cites }, template('join.line'));
  } else if (headline) {
    identity.push(template(`identity.${lang}`), headline);
    if (years !== null) {
      identity.push(template(`years.${lang}`), { kind: 'derived', key: 'years', text: formatYears(years) });
      if (lang === 'en') identity.push(template(years === 1 ? 'years.end.en.one' : 'years.end.en'));
    }
    identity.push(template('punct.end'));
  }
  const matched = selection.sections.skills.filter(id => {
    const c = master.clauses.find(c => c.id === id)!;
    return clauseRelevance(c.text, brief) > 0;
  }).map(clause).filter((s): s is Segment => s !== null).slice(0, 3);
  const skills: Segment[] = matched.length ? [template(`skills.${lang}`), ...matched.flatMap((s, i) => i ? [template(lang === 'ar' ? 'punct.comma.ar' : 'punct.comma'), s] : [s]), template('punct.end')] : [];
  const closing = [template(`closing.${lang}`), ...(name ? [name] : []), ...(phone ? [template('join.line'), phone] : [])];
  return { lang, name, application, identity, skills, closing };
}
export function composeEmail(input: CompositionInput & { answers: RequestedContext['answers']; masterAnswers?: RequestedContext['masterAnswers'] }):
  { subject: ComposedText; body: ComposedText; words: number } | { blocked: 'too_long' | 'no_name' | 'lang_mismatch' | 'subject_unresolved' | 'invalid_subject' } {
  if (!input.master.clauses.some(c => c.id === input.selection.sections.name && c.kind === 'name')) return { blocked: 'no_name' };
  const p = compositionParts(input);
  if (!p.name) return { blocked: 'lang_mismatch' };
  const fields = answerRequestedFields(input.brief, { answers: input.answers, masterAnswers: input.masterAnswers, lang: p.lang });
  const subjectParts = subjectSegments(input.brief, p.name);
  if (!subjectParts) return { blocked: 'subject_unresolved' };
  const subject = composed(subjectParts);
  // Same subject constraints as gmail/mime.ts: reject before an application can be ready.
  if (/[\r\n\0]/.test(subject.text) || !subject.text.trim() || subject.text.length > 300) return { blocked: 'invalid_subject' };
  const bodyFor = (skills: Segment[]) => composed([template(`greeting.${p.lang}`), ...p.application, ...p.identity, ...skills,
    ...fields.lines.flatMap(line => [...line, template('join.line')]), template(`attached.${p.lang}`), ...p.closing]);
  let body = bodyFor(p.skills);
  if (wordCount(body.text) > 120) body = bodyFor([]);
  if (hasPlaceholder(subject.text) || hasPlaceholder(body.text)) return { blocked: 'subject_unresolved' };
  const words = wordCount(body.text);
  return words > 120 ? { blocked: 'too_long' } : { subject, body, words };
}
