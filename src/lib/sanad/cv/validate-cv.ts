import type { MasterCv, ClauseLang } from './types';
import type { TailoredSelection } from './tailor-code';
import type { ApprovedTranslations } from './segments';
import { approvedText } from './segments';
import { validateMaster } from './master';
import { clauseSlots } from './structure';
import { selectedClauseIds } from './job-vocabulary';
import { printedFields, selectionToCvV2, printedFieldText } from './selection-to-cv';
import { ACTIVITIES_TITLE, COURSES_TITLE, LINKS_TITLE, SKILLS_TITLE, LANGUAGES_TITLE } from './labels';
import { pickBilingual } from '../../cv-v2/schema/bilingual';
import { INVISIBLES, foreignLetters } from './claim-scan';
import { validationResult, type ValidationResult, type Violation } from './validate';
import { validateModelPiece } from './model-piece';

export { presetLabels } from './labels';
export interface ValidateCvInput {
  master: MasterCv; selection: TailoredSelection; lang: ClauseLang; approvedTranslations?: ApprovedTranslations;
}
type Mapping = ReturnType<typeof selectionToCvV2>;
const atPath = (root: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, key) =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined, root);

/** Public audit seam also lets tests exercise mapper omissions without changing the mapper's manifest. */
export function validateMappedCv(input: ValidateCvInput, mapping: Mapping): ValidationResult {
  const violations: Violation[] = [];
  let output = '';
  try {
    const { master, selection, lang, approvedTranslations } = input;
    if (validateMaster(master).length) throw new Error('Invalid master');
    if (selection.masterHash !== master.hash || selection.masterVersion !== master.version) violations.push({ code: 'stale_master' });
    if (Object.values(selection.generated?.bullets ?? {}).filter(p => p.ok).length > 6) violations.push({ code: 'unexpected_field', path: 'generated.bullets' });
    const selected = new Set(selectedClauseIds(selection.sections));
    const byId = new Map(master.clauses.map(c => [c.id, c.text]));
    for (const id of selected) if (!byId.has(id)) violations.push({ code: 'unknown_clause', token: id });
    if (violations.some(v => v.code === 'unknown_clause')) return validationResult('', violations);
    const kinds = new Map(master.clauses.map(c => [c.id, c.kind]));
    for (const slot of clauseSlots(selection.sections)) for (const id of slot.ids)
      // The headline is the best of the customer's own titles (I-T2): its headline or one of its experience titles.
      if (kinds.get(id) !== slot.kind && !(slot.kind === 'headline' && kinds.get(id) === 'exp_title'))
        violations.push({ code: 'clause_wrong_slot', path: slot.section, token: id });
    const fields = printedFields(master, selection.sections, lang, { certificationsBeforeEducation: selection.certificationsBeforeEducation, generated: selection.generated });
    const expected = new Map<string, string>();
    for (const f of fields) {
      for (const id of f.clauseIds) {
        if (!byId.has(id)) violations.push({ code: 'unknown_clause', path: f.path });
        if (!selected.has(id)) violations.push({ code: 'clause_not_selected', path: f.path });
      }
      const text = f.generated ? f.piece!.text : printedFieldText(f, id => approvedText(id, byId.get(id)!, approvedTranslations));
      if (f.generated) {
        const checked = validateModelPiece(f.piece!, { master, selection, brief: null, lang,
          kind: f.clauseId ? 'bullet' : 'summary', clauseId: f.clauseId, approvedTranslations });
        if (!checked.ok) violations.push({ code: 'model_new_content', path: f.path });
      }
      expected.set(f.path, text);
      if (atPath(mapping, f.path) !== text) violations.push({ code: 'clause_altered', path: f.path });
    }
    const printed: string[] = [];
    const leaf = (path: string, text: string) => {
      if (!text) return;
      printed.push(text);
      // Both renderer entry points must have the same approved snapshot.
      const canonical = path.replace(/^document\.profile\./, 'profile.');
      if (expected.has(canonical)) {
        if (expected.get(canonical) !== text) violations.push({ code: 'clause_altered', path });
      } else if (!fixedLabel(path, text, mapping, lang)) violations.push({ code: 'unexpected_field', path });
      if (INVISIBLES.test(text)) violations.push({ code: 'invisible_chars', path });
      if (foreignLetters(text)) violations.push({ code: 'foreign_script', path });
    };
    // Independent of printedFields: inspect every textual Profile leaf, including future schema
    // additions, raw contact/date/URL strings, and whichever bilingual side pickBilingual uses.
    const walk = (value: unknown, path: string): void => {
      if (typeof value === 'string') { leaf(path, value); return; }
      // The adapter keeps dates in clauses, so `isCurrent` must never synthesise
      // a Present/tenure claim. Unexpected numeric leaves could render as text too.
      if ((typeof value === 'boolean' && value) || typeof value === 'number') {
        violations.push({ code: 'unexpected_field', path }); return;
      }
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) { value.forEach((v, i) => walk(v, `${path}.${i}`)); return; }
      const obj = value as Record<string, unknown>;
      if (typeof obj.ar === 'string' && typeof obj.en === 'string') {
        const side = obj[lang] ? lang : lang === 'ar' ? 'en' : 'ar';
        leaf(`${path}.${side}`, pickBilingual({ ar: obj.ar, en: obj.en }, lang));
        return;
      }
      for (const [key, v] of Object.entries(obj)) {
        if (['id', 'userId', 'createdAt', 'updatedAt'].includes(key)) continue;
        walk(v, `${path}.${key}`);
      }
    };
    walk(mapping.profile, 'profile');
    walk(mapping.document.profile, 'document.profile');
    leaf('document.title', mapping.document.title);
    for (const [i, block] of mapping.document.blocks.entries()) {
      // Content/title inspection is intentionally conservative, including hidden blocks.
      if (block.customContent) walk(block.customContent, `document.blocks.${i}.customContent`);
      if (block.style.customTitle) walk(block.style.customTitle, `document.blocks.${i}.style.customTitle`);
      // Future text properties on blocks cannot silently evade the manifest.
      for (const [key, value] of Object.entries(block)) if (!['id', 'type', 'order', 'column', 'visible', 'style', 'customContent'].includes(key))
        walk(value, `document.blocks.${i}.${key}`);
    }
    const watermark = mapping.document.theme.page?.watermark?.text;
    if (watermark) leaf('document.theme.page.watermark.text', watermark);
    output = printed.join('\n');
  } catch { violations.push({ code: 'validator_error' }); }
  return validationResult(output, violations);
}
function fixedLabel(path: string, text: string, mapping: Mapping, lang: ClauseLang): boolean {
  const canonical = path.replace(/^document\.profile\./, 'profile.');
  if (text === 'none' && (/^profile\.skills\.\d+\.level$/.test(canonical)
    || /^profile\.gcc\.(?:visaStatus|maritalStatus|saudizationCategory)$/.test(canonical))) return true;
  const title = /^document\.blocks\.(\d+)\.style\.customTitle\.(ar|en)$/.exec(path);
  const block = title ? mapping.document.blocks[Number(title[1])] : undefined;
  return !!block && ((block.type === 'custom-text'
    && ((block.id === 'master-links' && text === LINKS_TITLE[lang])
      || (block.id === 'master-skills' && text === SKILLS_TITLE[lang])
      || (block.id === 'master-languages' && text === LANGUAGES_TITLE[lang])
      || (block.id === 'master-courses' && text === COURSES_TITLE[lang])))
    || (block.type === 'volunteer' && block.id === 'master-activities' && text === ACTIVITIES_TITLE[lang]));
}
export function validateTailoredCv(input: ValidateCvInput): ValidationResult {
  try {
    const { master, selection, lang, approvedTranslations } = input;
    const ids = new Set(master.clauses.map(c => c.id));
    const unknown = selectedClauseIds(selection.sections).filter(id => !ids.has(id));
    if (unknown.length) return validationResult('', [
      ...unknown.map(token => ({ code: 'unknown_clause' as const, token })),
      ...(selection.masterHash !== master.hash || selection.masterVersion !== master.version ? [{ code: 'stale_master' as const }] : []),
    ]);
    return validateMappedCv(input, selectionToCvV2(master, selection.sections, lang,
      { certificationsBeforeEducation: selection.certificationsBeforeEducation, approvedTranslations, generated: selection.generated }));
  } catch { return validationResult('', [{ code: 'validator_error' }]); }
}
/** Clause order follows the field manifest, but each selected clause is expected once.
 * The current renderer repeats the selected headline when it is also an experience title;
 * PDF matching permits only the explicit multiplicities in this list. */
export function expectedPrintedStrings(master: MasterCv, selection: TailoredSelection, lang: ClauseLang, approvedTranslations?: ApprovedTranslations): string[] {
  if (selection.masterHash !== master.hash || selection.masterVersion !== master.version) throw new Error('Stale selection');
  return printedFields(master, selection.sections, lang, { certificationsBeforeEducation: selection.certificationsBeforeEducation, generated: selection.generated })
    // These profile inventories are metadata: the adapter prints custom text blocks instead.
    .filter(f => !f.path.startsWith('profile.socialLinks.') && !f.path.startsWith('profile.skills.') && !f.path.startsWith('profile.languages.')
      && !f.path.startsWith('profile.courses.'))
    .flatMap(f => f.generated ? [f.piece!.text] : f.clauseIds.map(id => {
      const clause = master.clauses.find(c => c.id === id);
      if (!clause) throw new Error('Unknown clause');
      return approvedText(id, clause.text, approvedTranslations);
    }));
}

/** Contacts bypass punctuation-insensitive prose matching in the PDF gate. */
export function expectedPrintedIdentifiers(master: MasterCv, selection: TailoredSelection, lang: ClauseLang, approvedTranslations?: ApprovedTranslations): string[] {
  const printed = expectedPrintedStrings(master, selection, lang, approvedTranslations);
  const ids = new Set(selectedClauseIds(selection.sections));
  return master.clauses.filter(c => ids.has(c.id) && ['email', 'phone', 'link'].includes(c.kind))
    .map(c => approvedText(c.id, c.text, approvedTranslations)).filter(text => printed.includes(text));
}
