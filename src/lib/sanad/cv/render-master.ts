import { ProfileSchema, type Profile } from '../../cv-v2/schema/profile';
import { DocumentSchema, type Document } from '../../cv-v2/schema/document';
import type { BilingualText } from '../../cv-v2/schema/bilingual';
import { CLASSIC_PROFESSIONAL } from '../../cv-v2/presets/classic-professional';
import { validateMaster } from './master';
import type { ClauseLang, MasterCv, MasterSections, YearMonth } from './types';

export const MASTER_PRESET = 'classic-professional';
type MapOptions = { lang: ClauseLang; years: number | null };
export interface PrintedField { path: string; clauseIds: string[]; separator: string }

/** Display adapter, not a translation. Paths are dot-separated, array indexes are numeric,
 * and roots are profile/document (the document.profile snapshot is the same profile).
 * Includes single-clause fields and empty fields as well as every joined text leaf.
 * All joins live here, including the experience subtitle and education title that cv-v2
 * would otherwise assemble inside its renderer. Parsed dates never become display text.
 */
function mapFields(master: MasterCv, s: MasterSections, lang: ClauseLang) {
  const byId = new Map(master.clauses.map(c => [c.id, c]));
  const fields: PrintedField[] = [];
  const text = (path: string, ids: (string | null)[], separator = ''): string => {
    const clauseIds = ids.filter((id): id is string => id !== null);
    fields.push({ path, clauseIds, separator });
    return clauseIds.map(id => {
      const clause = byId.get(id);
      if (!clause) throw new Error('Unknown master clause');
      return clause.text;
    }).join(separator);
  };
  // Keep the entire field on the render side, irrespective of each clause's language.
  // Text primitives use unicode-bidi: plaintext; no clause is hidden by pickBilingual.
  const bi = (path: string, ids: (string | null)[], separator = ''): BilingualText => ({
    ar: '', en: '', [lang]: text(`${path}.${lang}`, ids, separator),
  });
  const timestamp = '1970-01-01T00:00:00.000Z';
  const profile = ProfileSchema.parse({ id: 'sanad-master', userId: 'sanad',
    fullName: bi('profile.fullName', [s.name]), jobTitle: bi('profile.jobTitle', [s.headline]),
    summary: bi('profile.summary', s.summary, '\n'), photoUrl: '',
    contact: { email: text('profile.contact.email', [s.contact.email]),
      phone: text('profile.contact.phone', [s.contact.phone]), location: bi('profile.contact.location', [s.contact.location]) },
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
      return { id: x.id, degree: bi(`${p}.degree`, [x.degree, x.field], ' — '), fieldOfStudy: { ar: '', en: '' },
        institution: bi(`${p}.institution`, [x.institution, x.dates], ' • '),
        description: bi(`${p}.description`, x.notes, '\n'), startDate: '', endDate: '' };
    }),
    certifications: s.certifications.map((x, i) => ({ id: x.id,
      name: bi(`profile.certifications.${i}.name`, [x.name]),
      issuer: bi(`profile.certifications.${i}.issuer`, [x.issuer, x.date], ' • '), date: '' })),
    courses: s.courses.map((x, i) => ({ id: x.id, name: bi(`profile.courses.${i}.name`, [x.name]),
      provider: bi(`profile.courses.${i}.provider`, [x.provider, x.date], ' • '), date: '' })),
    skills: s.skills.map((id, i) => ({ id, name: bi(`profile.skills.${i}.name`, [id]), level: 'none' })),
    languages: s.languages.map((x, i) => ({ id: x.id, name: bi(`profile.languages.${i}.name`, [x.name]),
      proficiency: bi(`profile.languages.${i}.proficiency`, [x.level]) })),
    projects: s.projects.map((x, i) => ({ id: x.id, name: bi(`profile.projects.${i}.name`, [x.name]),
      description: bi(`profile.projects.${i}.description`, [x.description]) })),
    createdAt: timestamp, updatedAt: timestamp });
  const blocks = structuredClone(CLASSIC_PROFESSIONAL.blocks)
    .filter(b => !['awards', 'volunteer', 'interests'].includes(b.type));
  blocks.push({ id: 'master-courses', type: 'courses', order: 0, column: 'main', visible: true, style: {} });
  // Links alone need a custom section: the social-links block repeats label + URL.
  // One compact block, all links together, no per-language runs or blank paragraphs.
  if (s.contact.links.length) blocks.push({ id: 'master-links', type: 'custom-text', column: 'main',
    order: 0, visible: true, style: { customTitle: { ar: 'روابط', en: 'Links' } },
    customContent: bi(`document.blocks.${blocks.length}.customContent`, s.contact.links, '\n') });
  blocks.forEach((b, i) => { b.order = i; });
  const document = DocumentSchema.parse({ ...structuredClone(CLASSIC_PROFESSIONAL), id: 'sanad-master', userId: 'sanad',
    profileId: profile.id, title: '', language: lang, blocks, profile, createdAt: timestamp, updatedAt: timestamp });
  return { profile, document, fields };
}

/** Same builder owns the mapped strings and their provenance; supplied sections may be a tailored selection. */
export function printedFields(master: MasterCv, sections: MasterSections, lang: ClauseLang): PrintedField[] {
  return mapFields(master, sections, lang).fields;
}
/** Single column, text-only ATS layout. No photo/GCC/references or generated content. */
export function masterToCvV2(master: MasterCv, opts: MapOptions): { profile: Profile; document: Document } {
  if (validateMaster(master).length) throw new Error('Invalid master');
  const { profile, document } = mapFields(master, master.sections, opts.lang);
  return { profile, document };
}
function monthIndex(value: YearMonth): number {
  const [year, month] = value.split('-').map(Number); return year * 12 + Math.max(1, month) - 1;
}
/** Non-overlapping elapsed months; year-only dates use January, open spans use the supplied UTC month. */
export function maxPagesFor(years: number | null, master: MasterCv, nowMs: number): 1 | 2 {
  if (years !== null && Number.isFinite(years) && years >= 0) return years <= 5 ? 1 : 2;
  const now = new Date(nowMs), current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const ranges = master.sections.experiences.flatMap(x => {
    if (!x.start || !x.end) return [];
    const start = monthIndex(x.start), end = x.end === 'present' ? current : monthIndex(x.end);
    return end > start ? [[start, end]] : [];
  }).sort((a, b) => a[0] - b[0]);
  let months = 0, through = -Infinity;
  for (const [start, end] of ranges) { months += Math.max(0, end - Math.max(start, through)); through = Math.max(through, end); }
  return months / 12 > 5 ? 2 : 1;
}
let tail: Promise<void> = Promise.resolve();
/** One Sanad Chromium at a time, including after a render failure. Renderer/global 2-slot cap is untouched. */
export async function renderMasterPdf(master: MasterCv, opts: MapOptions & { nowMs: number }) {
  const mapping = masterToCvV2(master, opts), maxPages = maxPagesFor(opts.years, master, opts.nowMs);
  const previous = tail; let release!: () => void;
  tail = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    const { renderCvPdf } = await import('../../cv-v2/render/render-cv-pdf');
    const result = await renderCvPdf({ ...mapping, language: opts.lang, atsMode: true, watermark: false, origin: 'http://127.0.0.1' });
    return { ...result, overPageLimit: result.pages > maxPages };
  } finally { release(); }
}
