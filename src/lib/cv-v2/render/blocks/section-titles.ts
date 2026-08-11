/**
 * Bilingual section titles — the canonical labels used by every block.
 *
 * A block can override its title via `block.style.customTitle` for user-personalized
 * documents (e.g. "Career Highlights" instead of "Work Experience").
 */

import type { Block, BlockType } from '../../schema/block';
import type { BilingualText } from '../../schema/bilingual';

export const SECTION_TITLES: Record<BlockType, BilingualText> = {
  header: { ar: '', en: '' },            // header has no title — it IS the title
  summary: { ar: 'الملخص المهني', en: 'Professional Summary' },
  experience: { ar: 'الخبرة العملية', en: 'Work Experience' },
  education: { ar: 'التعليم', en: 'Education' },
  skills: { ar: 'المهارات', en: 'Skills' },
  languages: { ar: 'اللغات', en: 'Languages' },
  certifications: { ar: 'الشهادات', en: 'Certifications' },
  projects: { ar: 'المشاريع', en: 'Projects' },
  awards: { ar: 'الجوائز', en: 'Awards' },
  volunteer: { ar: 'العمل التطوعي', en: 'Volunteering' },
  interests: { ar: 'الاهتمامات', en: 'Interests' },
  references: { ar: 'المراجع', en: 'References' },
  strengths: { ar: 'نقاط القوة', en: 'Top Strengths' },
  'gcc-info': { ar: 'البيانات الشخصية', en: 'Personal Information' },
  'portfolio-link': { ar: 'البورتفوليو', en: 'Portfolio' },
  publications: { ar: 'المنشورات', en: 'Publications' },
  courses: { ar: 'الدورات', en: 'Courses' },
  'social-links': { ar: 'حسابات التواصل', en: 'Social Profiles' },
  'custom-text': { ar: '', en: '' },
  spacer: { ar: '', en: '' },
  divider: { ar: '', en: '' },
  'qr-code': { ar: '', en: '' },
};

export function getSectionTitle(type: BlockType, language: 'ar' | 'en'): string {
  return SECTION_TITLES[type][language];
}

/**
 * ONE title rule for every renderer (PDF blocks + DOCX builder mirror this):
 *
 *   1. `block.style.showTitle === false` suppresses the heading entirely.
 *   2. Custom title: requested language, falling back to the OTHER language —
 *      a user who renamed a section Arabic-only must still get a heading in
 *      the English export (previously `customTitle[language]` returned '' and
 *      the section printed headless in the other language).
 *   3. Otherwise the canonical bilingual label for the block type.
 *
 * Blocks pass the returned string to SectionWrapper, which renders no title
 * row for an empty string — so rule 1 needs no extra handling downstream.
 */
export function resolveSectionTitle(block: Block, language: 'ar' | 'en'): string {
  if (block.style?.showTitle === false) return '';
  const custom = block.style?.customTitle;
  if (custom) {
    const other = language === 'ar' ? 'en' : 'ar';
    const picked = (custom[language] || '').trim() || (custom[other] || '').trim();
    if (picked) return picked;
  }
  return getSectionTitle(block.type, language);
}
