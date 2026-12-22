import { ProfileSchema, type Profile } from '../../cv-v2/schema/profile';
import { DocumentSchema, type Document } from '../../cv-v2/schema/document';
import type { BilingualText } from '../../cv-v2/schema/bilingual';
import { PRESETS } from '../../cv-v2/presets';
import { ACTIVITIES_TITLE, COURSES_TITLE, LINKS_TITLE, SKILLS_TITLE, LANGUAGES_TITLE } from './labels';
import { validateMaster } from './master';
import { linkedinUrl } from './linkedin';
import type { ClauseLang, MasterCv, MasterSections } from './types';
import { approvedText, type ApprovedTranslations } from './segments';
import type { GeneratedPieces, ModelPiece } from './model-piece';
import { groupSkills, SKILL_GROUP_LABELS } from './skill-groups';

export const MASTER_PRESET = 'classic-professional';
export interface SelectionMapOptions { certificationsBeforeEducation?: boolean; approvedTranslations?: ApprovedTranslations; generated?: GeneratedPieces }
export interface PrintedField { path: string; clauseIds: string[]; separator: string; generated?: true; piece?: ModelPiece; clauseId?: string; groups?: string[][];
  /** With groups: join each group's clauses with this (one line per item) instead of «a (b)». */
  inner?: string;
  /** With groups: a generated label printed before each group (skills, owner 4-أ); listed in presetLabels. */
  labels?: string[] }

/** Formatting and provenance use the same manifest, including language parentheses. */
export function printedFieldText(field: PrintedField, resolve: (id: string) => string): string {
  return field.groups ? field.groups.map((ids, k) => (field.labels?.[k] ? `${field.labels[k]} ` : '')
    + (field.inner !== undefined ? ids.map(resolve).join(field.inner) : resolve(ids[0]) + (ids[1] ? ` (${resolve(ids[1])})` : ''))).join(field.separator)
    : field.clauseIds.map(resolve).join(field.separator);
}

/** Display adapter, not a translation. Paths are dot-separated, array indexes are numeric,
 * and roots are profile/document (the document.profile snapshot is the same profile).
 * Includes single-clause fields and empty fields as well as every joined text leaf.
 * All joins live here, including the experience subtitle and education title that cv-v2
 * would otherwise assemble inside its renderer. Parsed dates never become display text.
 */
function mapFields(master: MasterCv, s: MasterSections, lang: ClauseLang, opts: SelectionMapOptions = {}) {
  const byId = new Map(master.clauses.map(c => [c.id, c]));
  const fields: PrintedField[] = [];
  const text = (path: string, ids: (string | null)[], separator = ''): string => {
    const clauseIds = ids.filter((id): id is string => id !== null);
    const bulletId = /^profile\.experiences\.\d+\.responsibilities\.\d+\.(?:ar|en)$/.test(path) ? clauseIds[0] : undefined;
    const piece = path === `profile.summary.${lang}` ? opts.generated?.summary : bulletId ? opts.generated?.bullets[bulletId] : null;
    if (piece?.ok && piece.lang === lang) {
      fields.push({ path, clauseIds: piece.cites, separator: '', generated: true, piece, ...(bulletId ? { clauseId: bulletId } : {}) });
      return piece.text;
    }
    fields.push({ path, clauseIds, separator });
    return clauseIds.map(id => {
      const clause = byId.get(id);
      if (!clause) throw new Error('Unknown master clause');
      return approvedText(id, clause.text, opts.approvedTranslations);
    }).join(separator);
  };
  // Keep the entire field on the render side, irrespective of each clause's language.
  // Text primitives use unicode-bidi: plaintext; no clause is hidden by pickBilingual.
  const bi = (path: string, ids: (string | null)[], separator = ''): BilingualText => ({
    ar: '', en: '', [lang]: text(`${path}.${lang}`, ids, separator),
  });
  const timestamp = '1970-01-01T00:00:00.000Z';
  // #108: a LinkedIn link prints in the header contact row (clickable); other links keep their own block.
  const linkedin = s.contact.links.find(id => linkedinUrl(byId.get(id)?.text ?? '')) ?? null;
  const otherLinks = s.contact.links.filter(id => id !== linkedin);
  const profile = ProfileSchema.parse({ id: 'sanad-master', userId: 'sanad',
    fullName: bi('profile.fullName', [s.name]), jobTitle: bi('profile.jobTitle', [s.headline]),
    // #108: Sanad's own summary sentences read as one paragraph; customer lines keep their line breaks.
    summary: bi('profile.summary', s.summary, s.summary.length && s.summary.every(id => byId.get(id)?.origin === 'sanad_polished') ? ' ' : '\n'), photoUrl: '',
    contact: { email: text('profile.contact.email', [s.contact.email]),
      phone: text('profile.contact.phone', [s.contact.phone]), location: bi('profile.contact.location', [s.contact.location]),
      ...(linkedin ? { linkedin: text('profile.contact.linkedin', [linkedin]) } : {}) },
    socialLinks: s.contact.links.map((id, i) => ({ id, label: bi(`profile.socialLinks.${i}.label`, [id]),
      url: text(`profile.socialLinks.${i}.url`, [id]) })),
    experiences: s.experiences.map((x, i) => {
      const p = `profile.experiences.${i}`;
      return { id: x.id, jobTitle: bi(`${p}.jobTitle`, [x.title]),
        company: bi(`${p}.company`, [x.company, x.location, x.dates], ' • '), location: { ar: '', en: '' },
        startDate: '', endDate: '', isCurrent: false,
        responsibilities: x.bullets.map((id, j) => bi(`${p}.responsibilities.${j}`, [id])) };
    }),
    education: s.education.map((x, i) => {
      const p = `profile.education.${i}`;
      // Non-degree entries (e.g. an assistantship) may have their title in notes.
      // Put that first source line in the title slot, once, above the institution.
      const noteTitle = !x.degree && !x.field ? x.notes[0] : undefined;
      return { id: x.id, degree: bi(`${p}.degree`, noteTitle ? [noteTitle] : [x.degree, x.field], ' — '), fieldOfStudy: { ar: '', en: '' },
        institution: bi(`${p}.institution`, [x.institution, x.dates], ' • '),
        description: bi(`${p}.description`, noteTitle ? x.notes.slice(1) : x.notes, '\n'), startDate: '', endDate: '' };
    }),
    certifications: s.certifications.map((x, i) => ({ id: x.id,
      name: bi(`profile.certifications.${i}.name`, [x.name]),
      issuer: bi(`profile.certifications.${i}.issuer`, [x.issuer, x.date], ' • '), date: '' })),
    courses: s.courses.map((x, i) => ({ id: x.id, name: bi(`profile.courses.${i}.name`, [x.name]),
      provider: bi(`profile.courses.${i}.provider`, [x.provider, x.date], ' • '), date: '' })),
    // Volunteer uses the same item typography as courses and honors customTitle.
    // Join the original date here: the engine's parsed dates must never rewrite it.
    volunteer: (s.activities ?? []).map((x, i) => ({ id: x.id,
      role: bi(`profile.volunteer.${i}.role`, [x.name, x.organization, x.date], ' — '),
      organization: { ar: '', en: '' }, startDate: '', endDate: '' })),
    skills: s.skills.map((id, i) => ({ id, name: bi(`profile.skills.${i}.name`, [id]), level: 'none' })),
    languages: s.languages.map((x, i) => ({ id: x.id, name: bi(`profile.languages.${i}.name`, [x.name]),
      proficiency: bi(`profile.languages.${i}.proficiency`, [x.level]) })),
    projects: s.projects.map((x, i) => ({ id: x.id, name: bi(`profile.projects.${i}.name`, [x.name]),
      description: bi(`profile.projects.${i}.description`, [x.description]) })),
    createdAt: timestamp, updatedAt: timestamp });
  const preset = PRESETS[MASTER_PRESET];
  const blocks = structuredClone(preset.blocks)
    .filter(b => !['awards', 'volunteer', 'interests'].includes(b.type));
  blocks.push({ id: 'master-courses', type: 'courses', order: 0, column: 'main', visible: true, style: {} });
  if (s.activities?.length) blocks.push({ id: 'master-activities', type: 'volunteer', order: 0,
    column: 'main', visible: true, style: { customTitle: { ...ACTIVITIES_TITLE } } });
  const sectionOrder = ['header', 'summary', 'experience', 'experiences', 'education', 'certifications', 'courses', 'skills', 'languages', 'projects', 'volunteer'];
  if (opts.certificationsBeforeEducation) {
    const ci = sectionOrder.indexOf('certifications'), ei = sectionOrder.indexOf('education');
    [sectionOrder[ci], sectionOrder[ei]] = [sectionOrder[ei], sectionOrder[ci]];
  }
  blocks.sort((a, b) => sectionOrder.indexOf(a.type) - sectionOrder.indexOf(b.type));
  // cv-v2's ATS skills mode still draws pills. Use its wrapping paragraph primitive
  // instead; the profile inventory is metadata, just like socialLinks below.
  const skillsIndex = blocks.findIndex(b => b.type === 'skills');
  if (skillsIndex < 0) throw new Error('MASTER_PRESET has no skills block');
  // Owner 4-أ: labelled groups (programs / technical / soft), one line each; a single group prints as one plain line.
  const shown = (id: string) => approvedText(id, byId.get(id)?.text ?? '', opts.approvedTranslations);
  const skillGroups = groupSkills(s.skills.map(id => ({ id, text: shown(id) })));
  if (skillGroups.length > 1) {
    const skillsField: PrintedField = { path: `document.blocks.${skillsIndex}.customContent.${lang}`,
      clauseIds: skillGroups.flatMap(g => g.ids), groups: skillGroups.map(g => g.ids),
      labels: skillGroups.map(g => SKILL_GROUP_LABELS[g.kind][lang]), separator: '\n', inner: lang === 'ar' ? '، ' : ', ' };
    fields.push(skillsField);
    blocks[skillsIndex] = { ...blocks[skillsIndex], id: 'master-skills', type: 'custom-text',
      style: { customTitle: { ...SKILLS_TITLE } }, customContent: { ar: '', en: '', [lang]: printedFieldText(skillsField, shown) } };
  } else blocks[skillsIndex] = { ...blocks[skillsIndex], id: 'master-skills', type: 'custom-text',
    style: { customTitle: { ...SKILLS_TITLE } },
    customContent: bi(`document.blocks.${skillsIndex}.customContent`, s.skills, lang === 'ar' ? '، ' : ', ') };
  const languagesIndex = blocks.findIndex(b => b.type === 'languages');
  if (languagesIndex < 0) throw new Error('MASTER_PRESET has no languages block');
  const languageField: PrintedField = { path: `document.blocks.${languagesIndex}.customContent.${lang}`,
    clauseIds: s.languages.flatMap(x => [x.name, ...(x.level ? [x.level] : [])]),
    groups: s.languages.map(x => [x.name, ...(x.level ? [x.level] : [])]), separator: lang === 'ar' ? '، ' : ', ' };
  fields.push(languageField);
  blocks[languagesIndex] = { ...blocks[languagesIndex], id: 'master-languages', type: 'custom-text',
    style: { customTitle: { ...LANGUAGES_TITLE } }, customContent: { ar: '', en: '',
      [lang]: printedFieldText(languageField, id => approvedText(id, byId.get(id)!.text, opts.approvedTranslations)) } };
  // #108: one plain line per course («name • provider • date»): a long course list no longer adds a page.
  const coursesIndex = blocks.findIndex(b => b.id === 'master-courses');
  if (coursesIndex >= 0 && s.courses.length) {
    const coursesField: PrintedField = { path: `document.blocks.${coursesIndex}.customContent.${lang}`,
      clauseIds: s.courses.flatMap(x => [x.name, x.provider, x.date].filter((id): id is string => !!id)),
      groups: s.courses.map(x => [x.name, x.provider, x.date].filter((id): id is string => !!id)), separator: '\n', inner: ' • ' };
    fields.push(coursesField);
    blocks[coursesIndex] = { ...blocks[coursesIndex], type: 'custom-text', style: { customTitle: { ...COURSES_TITLE } },
      customContent: { ar: '', en: '', [lang]: printedFieldText(coursesField, id => approvedText(id, byId.get(id)!.text, opts.approvedTranslations)) } };
  }
  // Links alone need a custom section: the social-links block repeats label + URL.
  // One compact block, all links together, no per-language runs or blank paragraphs.
  if (otherLinks.length) blocks.push({ id: 'master-links', type: 'custom-text', column: 'main',
    order: 0, visible: true, style: { customTitle: { ...LINKS_TITLE } },
    customContent: bi(`document.blocks.${blocks.length}.customContent`, otherLinks, '\n') });
  blocks.forEach((b, i) => { b.order = i; });
  const document = DocumentSchema.parse({ ...structuredClone(preset), id: 'sanad-master', userId: 'sanad',
    profileId: profile.id, title: '', language: lang, blocks, profile, createdAt: timestamp, updatedAt: timestamp });
  return { profile, document, fields };
}

/** Same builder owns the mapped strings and their provenance; supplied sections may be a tailored selection. */
export function printedFields(master: MasterCv, sections: MasterSections, lang: ClauseLang, opts: SelectionMapOptions = {}): PrintedField[] {
  return mapFields(master, sections, lang, opts).fields;
}
/** Single column, text-only ATS layout. No photo/GCC/references or generated content. */
export function selectionToCvV2(master: MasterCv, sections: MasterSections, lang: ClauseLang, opts: SelectionMapOptions = {}): { profile: Profile; document: Document } {
  if (validateMaster(master).length) throw new Error('Invalid master');
  const { profile, document } = mapFields(master, sections, lang, opts);
  return { profile, document };
}
