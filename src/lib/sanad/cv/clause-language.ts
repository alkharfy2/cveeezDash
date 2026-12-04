import type { Clause, ClauseLang } from './types';
import type { ApprovedTranslations, Segment } from './segments';
import { isLangNeutral } from './verbatim';
import { scanClaimTokens, scanText } from './claim-scan';

/** The I-T4 language exception is shared by selection, translation and composition. */
export function clauseNeedsTranslation(clause: Clause, lang: ClauseLang): boolean {
  if (isLangNeutral(clause)) return false;
  // Detection is a majority vote; a Latin-majority course can still contain Arabic prose.
  if (lang === 'en' && /(?=\p{Script=Arabic})\p{L}/u.test(clause.text)) return true;
  const tool = lang === 'ar' && clause.kind === 'skill' && /^[\p{Script=Latin}\p{N}\s.+#/-]+$/u.test(clause.text)
    && scanClaimTokens(clause.text).some(t => t.kind === 'skill' && t.start === 0 && t.end === scanText(clause.text).length);
  return clause.lang !== lang && !isLangNeutral(clause) && !tool;
}
export function usableClause(clause: Clause, lang: ClauseLang, translations?: ApprovedTranslations): Segment | null {
  const translation = Object.values(translations ?? {}).find(t => t.sourceClauseId === clause.id);
  if (translation) return { kind: 'clause', clauseId: clause.id, text: translation.text };
  return clauseNeedsTranslation(clause, lang) ? null : { kind: 'clause', clauseId: clause.id, text: clause.text };
}
