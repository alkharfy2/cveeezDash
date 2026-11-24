import { createHash } from 'node:crypto';
import type { MasterCv, ClauseKind } from './types';
import { codeValueBound, type JobBrief } from './job-brief';
import { literalSubject } from './requested';
import type { TailoredSelection } from './tailor-code';
import { validateMaster } from './master';
import { selectedClauseIds } from './job-vocabulary';
import { normalizeVerbatim } from './verbatim';
import { TEMPLATE_REGISTRY, formatAnswer, formatYears, type ComposedText, type AnswerKey, type ApprovedTranslations } from './segments';
import { INVISIBLES, scanText, foreignLetters, scanClaimTokens, claimCovered, contentWords, isNeutralWord, modelWordCovered, hasNegation, type ClaimKind } from './claim-scan';
export { formatAnswer, formatYears } from './segments';
export { NEUTRAL_WORDS, scanClaimTokens } from './claim-scan';

export type ViolationCode = 'concat_mismatch' | 'unknown_template' | 'template_altered' | 'unknown_clause' | 'clause_altered'
  | 'clause_not_selected' | 'job_field_mismatch' | 'answer_mismatch' | 'derived_mismatch' | 'model_uncited'
  | 'model_cite_unknown' | 'invisible_chars' | 'foreign_script' | 'uncovered_claim' | 'model_new_content'
  | 'model_negation' | 'model_unsafe_notation' | 'clause_wrong_slot'
  | 'unexpected_field' | 'stale_master' | 'validator_error' | 'model_instruction';
export interface Violation { code: ViolationCode; segment?: number; path?: string; token?: string; kind?: ClaimKind }
export interface ValidationResult { ok: boolean; violations: Violation[]; validatorVersion: 'val-v1'; outputHash: string }
export function validationResult(text: string, violations: Violation[]): ValidationResult {
  return { ok: violations.length === 0, violations, validatorVersion: 'val-v1', outputHash: createHash('sha256').update(text).digest('hex') };
}
export interface ValidateComposedInput {
  composed: ComposedText; master: MasterCv; selection: TailoredSelection | null; brief: JobBrief | null; postText: string;
  answers: Partial<Record<AnswerKey, string>>; years: number | null; approvedTranslations?: ApprovedTranslations;
}
/** A ref has no independent brief slot: accept the literal code value only. Never infer a ref from prose. */
export function jobFieldValues(brief: JobBrief, field: 'title' | 'employer' | 'subject' | 'code' | 'ref'): string[] {
  if (field === 'title') return [brief.title];
  if (field === 'employer') return brief.employerName && !brief.confidential ? [brief.employerName] : [];
  if (field === 'subject') return brief.subjectInstruction ? [literalSubject(brief.subjectInstruction)].filter((v): v is string => !!v) : [];
  return field === 'code' || field === 'ref' ? brief.requestedFields.filter(f => f.kind === 'code' && f.value).map(f => f.value!) : [];
}

/** No logging of text or exceptions: violations are data for the caller's review, never telemetry. */
export function validateComposed(input: ValidateComposedInput): ValidationResult {
  const violations: Violation[] = [];
  let output = '';
  try {
    const { composed, master, selection, brief, postText, answers, years, approvedTranslations } = input;
    output = composed.text;
    if (typeof output !== 'string') throw new Error('Invalid output');
    if (validateMaster(master).length) throw new Error('Invalid master');
    const add = (code: ViolationCode, segment?: number) => violations.push({ code, ...(segment === undefined ? {} : { segment }) });
    if (composed.segments.map(s => s.text).join('') !== output) add('concat_mismatch');
    if (selection && (selection.masterHash !== master.hash || selection.masterVersion !== master.version)) add('stale_master');
    const byId = new Map(master.clauses.map(c => [c.id, c]));
    const selected = selection ? new Set(selectedClauseIds(selection.sections)) : new Set(byId.keys());
    for (const id of selected) if (!byId.has(id)) add('unknown_clause');
    const sources: { text: string; kind?: ClauseKind }[][] = [];
    let offset = 0;
    const spans: { start: number; end: number }[] = [];
    for (const [index, s] of composed.segments.entries()) {
      const text = scanText(s.text);
      spans.push({ start: offset, end: offset + text.length }); offset += text.length;
      const before = violations.length;
      let allowed: { text: string; kind?: ClauseKind }[] = [];
      switch (s.kind) {
        case 'template': {
          const template = Object.hasOwn(TEMPLATE_REGISTRY, s.templateId) ? TEMPLATE_REGISTRY[s.templateId] : undefined;
          if (!template) add('unknown_template', index);
          else if (template.text !== s.text) add('template_altered', index);
          else allowed = [{ text: template.text }];
          break;
        }
        case 'clause': {
          const clause = byId.get(s.clauseId);
          // A translation id can be used as well as the original clause id.
          const translated = approvedTranslations && Object.hasOwn(approvedTranslations, s.clauseId) ? approvedTranslations[s.clauseId] : undefined;
          const sourceId = clause?.id ?? translated?.sourceClauseId;
          const source = sourceId ? byId.get(sourceId) : undefined;
          if (!source) add('unknown_clause', index);
          else {
            if (!selected.has(source.id)) add('clause_not_selected', index);
            const approved = Object.values(approvedTranslations ?? {}).some(t => t.sourceClauseId === source.id && t.text === s.text);
            if (s.text !== source.text && !approved) add('clause_altered', index);
            allowed = [{ text: s.text }];
          }
          break;
        }
        case 'job': {
          const needle = normalizeVerbatim(s.text);
          if (!brief || !needle || !jobFieldValues(brief, s.field).includes(s.text)
            || (s.field === 'subject' ? !postText.includes(s.text) : !` ${normalizeVerbatim(postText)} `.includes(` ${needle} `))
            || ((s.field === 'code' || s.field === 'ref') && !brief.requestedFields.some(f => f.kind === 'code'
              && f.value === s.text && codeValueBound(postText, f.label, f.value)))) add('job_field_mismatch', index);
          else allowed = [{ text: s.text }];
          break;
        }
        case 'answer': {
          try {
            if (!['notice_period', 'expected_salary', 'current_salary'].includes(s.key) || s.text !== formatAnswer(s.key, answers[s.key])) add('answer_mismatch', index);
            else allowed = [{ text: s.text }];
          } catch { add('answer_mismatch', index); }
          break;
        }
        case 'derived': {
          try {
            if (s.key !== 'years' || s.text !== formatYears(years)) add('derived_mismatch', index);
            else allowed = [{ text: s.text }];
          } catch { add('derived_mismatch', index); }
          break;
        }
        case 'model': {
          if (s.text !== s.text.normalize('NFKC')) add('model_unsafe_notation', index);
          if (/\b(?:ignore|disregard|override)\b.{0,50}\b(?:instructions?|rules?|prompts?)\b|\b(?:system|developer)\s+(?:prompt|message)|\b(?:return|output)\s+(?:only\s+)?json|(?:تجاهل|اهمل).{0,40}(?:التعليمات|القواعد)|(?:تعليمات النظام)/iu.test(s.text)) add('model_instruction', index);
          if (!s.cites.length) add('model_uncited', index);
          for (const id of s.cites) {
            if (!byId.has(id) || !selected.has(id)) add('model_cite_unknown', index);
            else {
              const clause = byId.get(id)!;
              allowed.push({ text: clause.text, kind: clause.kind });
              allowed.push(...Object.values(approvedTranslations ?? {}).filter(t => t.sourceClauseId === id).map(t => ({ text: t.text, kind: clause.kind })));
            }
          }
          if (allowed.some(t => hasNegation(t.text)) || hasNegation(s.text)) add('model_negation', index);
          // Check every word, even Arabic content outside the closed claim vocabulary.
          for (const word of contentWords(s.text)) if (!isNeutralWord(word) && !allowed.some(t => modelWordCovered(word, t.text, t.kind)))
            violations.push({ code: 'model_new_content', segment: index, token: word });
          break;
        }
        default: throw new Error('Unknown segment kind');
      }
      // Failed provenance can never grant claim coverage.
      sources.push(violations.length === before ? allowed : []);
    }
    if (INVISIBLES.test(output)) add('invisible_chars');
    if (foreignLetters(output)) add('foreign_script');
    const final = scanText(output);
    // NFKC must not combine characters across provenance boundaries either.
    if (final !== composed.segments.map(s => scanText(s.text)).join('')) add('concat_mismatch');
    const cache = new Map<string, ReturnType<typeof scanClaimTokens>>();
    const scan = (t: string) => { if (!cache.has(t)) cache.set(t, scanClaimTokens(t)); return cache.get(t)!; };
    for (const claim of scan(final)) {
      const index = spans.findIndex(s => claim.start >= s.start && claim.end <= s.end);
      if (index < 0 || !sources[index].some(t => claimCovered(claim, t.text, scan(t.text), t.kind)))
        violations.push({ code: 'uncovered_claim', token: claim.token, kind: claim.kind, ...(index < 0 ? {} : { segment: index }) });
    }
  } catch { violations.push({ code: 'validator_error' }); }
  return validationResult(typeof output === 'string' ? output : '', violations);
}
