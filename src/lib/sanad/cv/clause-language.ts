import type { Clause, ClauseLang } from './types';
import type { ApprovedTranslations, Segment } from './segments';
import { isLangNeutral } from './verbatim';
import { isAcronym, scanClaimTokens } from './claim-scan';

/** Names whose Latin tokens must survive translation verbatim. */
export const NAME_FIELD_KINDS: readonly Clause['kind'][] = ['name', 'exp_company', 'edu_institution', 'cert_issuer',
  'course_provider', 'activity_organization', 'project_name', 'location', 'exp_location'];

// Translation equivalence only: do not broaden the job-matching vocabulary.
export const CONCEPT_SKILL_ARABIC: Record<string, readonly string[]> = {
  tax: ['ضرائب', 'ضريبة', 'ضريبي', 'ضريبية'], vat: ['القيمة المضافة'],
  e_invoicing: ['الفاتورة الإلكترونية', 'الفواتير الإلكترونية'],
  payroll: ['رواتب', 'مرتبات', 'أجور'], inventory: ['مخزون', 'مخازن', 'جرد'],
  ifrs: ['معايير التقارير المالية الدولية', 'معايير المحاسبة الدولية'], eas: ['معايير المحاسبة المصرية'],
  bim: ['نمذجة معلومات البناء', 'نمذجة معلومات المباني'], hvac: ['تكييف', 'التكييف والتهوية'],
  fire_fighting: ['مكافحة الحريق', 'مكافحة الحرائق', 'إطفاء'],
};
const conceptSkills = new Set(Object.keys(CONCEPT_SKILL_ARABIC));
/** The Arabic checker and literal-skill exception must protect the same Latin identifiers. */
export function protectedArabicLatinTokens(source: Pick<Clause, 'text' | 'kind'>): string[] {
  const identifiers = scanClaimTokens(source.text).filter(t => ['email', 'url'].includes(t.kind)
    || (t.kind === 'cert' && !['driving_license', 'own_car', 'eng_syndicate'].includes(t.token))
    || (t.kind === 'skill' && !conceptSkills.has(t.token)));
  return [...source.text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[.+#/-][A-Za-z0-9]+)*[+#]*/g)]
    .filter(m => NAME_FIELD_KINDS.includes(source.kind) || isAcronym(m[0]) || /[0-9.+#]/.test(m[0])
      || identifiers.some(t => m.index! < t.end && m.index! + m[0].length > t.start)).map(m => m[0]);
}

/** The I-T4 language exception is shared by selection, translation and composition. */
export function clauseNeedsTranslation(clause: Clause, lang: ClauseLang): boolean {
  if (isLangNeutral(clause)) return false;
  // Detection is a majority vote; a Latin-majority course can still contain Arabic prose.
  if (lang === 'en' && /(?=\p{Script=Arabic})\p{L}/u.test(clause.text)) return true;
  // #90 also keeps a Latin course title literal; the checker's existing protected-name list stays exact.
  if (lang === 'ar' && (NAME_FIELD_KINDS.includes(clause.kind) || clause.kind === 'course_name') && /\p{Script=Latin}/u.test(clause.text)
    && /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]+$/u.test(clause.text)) return false;
  let tool = false;
  if (lang === 'ar' && clause.kind === 'skill' && /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]+$/u.test(clause.text)) {
    const words = clause.text.trim().split(/\s+/u), protectedTokens = new Set(protectedArabicLatinTokens(clause));
    // Numeric product versions are also protected by the checker's digits_changed check.
    tool = words.length <= 3 && (protectedTokens.size > 0 || words.some(w => /\d/u.test(w)))
      && words.every(w => protectedTokens.has(w) || isAcronym(w) || /\d/u.test(w) || /^\p{Lu}[\p{L}\p{M}]/u.test(w));
  }
  return clause.lang !== lang && !isLangNeutral(clause) && !tool;
}
export function usableClause(clause: Clause, lang: ClauseLang, translations?: ApprovedTranslations): Segment | null {
  const translation = Object.values(translations ?? {}).find(t => t.sourceClauseId === clause.id);
  if (translation) return { kind: 'clause', clauseId: clause.id, text: translation.text };
  return clauseNeedsTranslation(clause, lang) ? null : { kind: 'clause', clauseId: clause.id, text: clause.text };
}
