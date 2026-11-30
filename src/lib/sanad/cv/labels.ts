import { CLASSIC_PROFESSIONAL } from '../../cv-v2/presets/classic-professional';
import { getSectionTitle } from '../../cv-v2/render/blocks/section-titles';

/** Sanad's text-only adapter adds these links and courses to the read-only preset. */
export const LINKS_TITLE = Object.freeze({ ar: 'روابط', en: 'Links' });
export const SKILLS_TITLE = Object.freeze({ ar: getSectionTitle('skills', 'ar'), en: getSectionTitle('skills', 'en') });
export function presetLabels(lang: 'ar' | 'en'): string[] {
  return [...new Set([...CLASSIC_PROFESSIONAL.blocks.filter(b => !['awards', 'volunteer', 'interests'].includes(b.type))
    .map(b => getSectionTitle(b.type, lang)), getSectionTitle('courses', lang), LINKS_TITLE[lang]])].filter(Boolean);
}
