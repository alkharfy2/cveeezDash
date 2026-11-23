import { createHash } from 'node:crypto';
import type { MasterCv, Clause } from './types';
import type { TailoredSelection } from './tailor-code';
import type { JobBrief } from './job-brief';
import { clauseRelevance } from './job-vocabulary';
import { isLangNeutral } from './verbatim';
import { scanClaimTokens, scanText } from './claim-scan';
import { answerRequestedFields, type RequestedContext } from './requested';
import { composed, template, formatYears, wordCount, type Segment, type ComposedText, type ApprovedTranslations } from './segments';

export interface CompositionInput {
  master: MasterCv; selection: TailoredSelection; brief: JobBrief; years: number | null; variantSeed: string;
  /** I-T5 hook: only reviewed clause translations may enter here, with their source clause id. */
  approvedTranslations?: ApprovedTranslations;
}
export const compositionLanguage = (brief: JobBrief): 'ar' | 'en' => brief.language === 'ar' ? 'ar' : 'en';
export const phrasingVariant = (seed: string): number => createHash('sha256').update(seed).digest().readUInt32BE(0) % 3;
/** Contacts without letters are language neutral. The only foreign prose exception is an Arabic tool/skill name. */
export function usableClause(clause: Clause, lang: 'ar' | 'en', translations?: ApprovedTranslations): Segment | null {
  const translation = Object.values(translations ?? {}).find(t => t.sourceClauseId === clause.id);
  if (translation) return { kind: 'clause', clauseId: clause.id, text: translation.text };
  const tool = lang === 'ar' && clause.kind === 'skill' && /^[\p{Script=Latin}\p{N}\s.+#/-]+$/u.test(clause.text)
    && scanClaimTokens(clause.text).some(t => t.kind === 'skill' && t.start === 0 && t.end === scanText(clause.text).length);
  if (clause.lang !== lang && !isLangNeutral(clause) && !tool) return null;
  return { kind: 'clause', clauseId: clause.id, text: clause.text };
}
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
  if (headline) {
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
  { subject: ComposedText; body: ComposedText; words: number } | { blocked: 'too_long' | 'no_name' | 'lang_mismatch' } {
  if (!input.master.clauses.some(c => c.id === input.selection.sections.name && c.kind === 'name')) return { blocked: 'no_name' };
  const p = compositionParts(input);
  if (!p.name) return { blocked: 'lang_mismatch' };
  const fields = answerRequestedFields(input.brief, { answers: input.answers, masterAnswers: input.masterAnswers, lang: p.lang });
  const subject = composed(input.brief.subjectInstruction
    ? [{ kind: 'job', field: 'subject', text: input.brief.subjectInstruction }]
    : [template(`subject.${p.lang}`), { kind: 'job', field: 'title', text: input.brief.title }]);
  const bodyFor = (skills: Segment[]) => composed([template(`greeting.${p.lang}`), ...p.application, ...p.identity, ...skills,
    ...fields.lines.flatMap(line => [...line, template('join.line')]), template(`attached.${p.lang}`), ...p.closing]);
  let body = bodyFor(p.skills);
  if (wordCount(body.text) > 120) body = bodyFor([]);
  const words = wordCount(body.text);
  return words > 120 ? { blocked: 'too_long' } : { subject, body, words };
}
