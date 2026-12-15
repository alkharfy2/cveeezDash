import { normalizeLoose } from '../../funnel/arabic';
import { containsQuantity } from './suggest';
import type { MasterCv, ClauseLang } from './types';
import type { TailoredSelection } from './tailor-code';
import { experienceRecency, refreshSelection } from './tailor-code';
import type { JobBrief } from './job-brief';
import { approvedText, composed, wordCount, type ApprovedTranslations } from './segments';
import { validateComposed } from './validate';
import { detectClauseLang } from './verbatim';

export interface ModelPiece {
  text: string; cites: string[]; lang: ClauseLang; ok: boolean; violations: string[];
  /** Retain sentence-level provenance; a union of citations must not hide a bad sentence. */
  sentences?: { text: string; cites: string[] }[];
}
export interface GeneratedPieces {
  promptVersion: string; summary: ModelPiece | null; bullets: Record<string, ModelPiece>; whyMe: ModelPiece | null;
}
export function eligibleBulletIds(selection: TailoredSelection): Set<string> {
  const recent = new Set(experienceRecency(selection.sections).slice(0, 2));
  return new Set(selection.sections.experiences.filter(x => recent.has(x.id)).flatMap(x => x.bullets));
}
export function validateModelPiece(piece: ModelPiece, input: { master: MasterCv; selection: TailoredSelection;
  brief: JobBrief | null; lang: ClauseLang; kind: 'summary' | 'bullet' | 'whyMe'; clauseId?: string; approvedTranslations?: ApprovedTranslations }): ModelPiece {
  const violations = new Set<string>();
  try {
    const { master, selection, brief, lang, kind, clauseId } = input;
    if (!piece.text.trim()) violations.add('model_empty');
    if (piece.lang !== lang || detectClauseLang(piece.text) !== lang) violations.add('model_wrong_language');
    if (wordCount(piece.text) > (kind === 'summary' ? 60 : 30)) violations.add('model_too_long');
    const sentenceCount = piece.text.split(/[.!?؟。]+(?:\s|$)/u).filter(s => s.trim()).length;
    if (sentenceCount > (kind === 'summary' ? 3 : 1)) violations.add('model_sentence_count');
    if (kind === 'whyMe') {
      // Only the template may address a target or assert quantities. Word/citation
      // coverage alone cannot distinguish "2 teams" from "2 projects".
      // An exact copy of one cited non-history clause (e.g. the customer's own summary) cannot
      // swap facts, so it is the one shape allowed to carry years or a title.
      const sentence = ' ' + normalizeLoose(piece.text) + ' ';
      const historyKinds = ['exp_title', 'exp_company', 'headline'];
      const history = master.clauses.filter(c => historyKinds.includes(c.kind));
      const cited = piece.cites.length === 1 ? master.clauses.find(c => c.id === piece.cites[0]) : undefined;
      const verbatimCopy = !!cited && !historyKinds.includes(cited.kind)
        && [cited.text, approvedText(cited.id, cited.text, input.approvedTranslations)].some(value => normalizeLoose(value) === normalizeLoose(piece.text));
      if (!verbatimCopy && (containsQuantity(piece.text) || /\b(?:years?|yrs?|apply|applying|position|role|application)\b|سنوات|سنين|سنة|وظيف|أتقدم/iu.test(piece.text)
        || history.some(c => piece.cites.includes(c.id)
          || [c.text, approvedText(c.id, c.text, input.approvedTranslations)].some(value => sentence.includes(' ' + normalizeLoose(value) + ' ')))))
        violations.add('model_unbound_fact');
    }
    if (kind === 'bullet') {
      if (!clauseId || !eligibleBulletIds(selection).has(clauseId)) violations.add('model_bullet_ineligible');
      if (!clauseId || !piece.cites.includes(clauseId)) violations.add('model_bullet_self_cite');
    }
    const check = (text: string, cites: string[]) => {
      for (const v of validateComposed({ composed: composed([{ kind: 'model', text, cites }]), master, selection,
        brief, postText: '', answers: {}, years: null, approvedTranslations: input.approvedTranslations }).violations) violations.add(v.code);
    };
    check(piece.text, piece.cites);
    if (piece.sentences) {
      if (piece.sentences.length > 3 || piece.sentences.map(s => s.text).join(' ') !== piece.text
        || JSON.stringify([...new Set(piece.sentences.flatMap(s => s.cites))]) !== JSON.stringify(piece.cites)) violations.add('model_sentence_provenance');
      for (const s of piece.sentences) {
        if (detectClauseLang(s.text) !== lang) violations.add('model_wrong_language');
        check(s.text, s.cites);
      }
    }
  } catch { violations.add('validator_error'); }
  return { ...piece, ok: violations.size === 0, violations: [...violations] };
}
/** Never upgrade a previously rejected piece. Recheck accepted cached pieces against the current selection. */
export function attachModelPieces(selection: TailoredSelection, generated: GeneratedPieces, master: MasterCv, brief: JobBrief, approvedTranslations?: ApprovedTranslations): TailoredSelection {
  const next = structuredClone(selection);
  const check = (piece: ModelPiece | null, kind: 'summary' | 'bullet' | 'whyMe', clauseId?: string) => piece?.ok
    ? validateModelPiece(piece, { master, selection: next, brief, lang: next.lang, kind, clauseId, approvedTranslations }) : piece;
  next.generated = { promptVersion: generated.promptVersion, summary: check(generated.summary, 'summary'),
    bullets: Object.fromEntries(Object.entries(generated.bullets).map(([id, p], index) => [id, index < 6 ? check(p, 'bullet', id)!
      : { ...p, ok: false, violations: [...new Set([...p.violations, 'model_bullet_limit'])] }])),
    whyMe: check(generated.whyMe, 'whyMe') };
  return refreshSelection(next, master);
}
