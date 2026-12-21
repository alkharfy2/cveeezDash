import { CLASSIC_PROFESSIONAL } from '../../cv-v2/presets/classic-professional';
import { getSectionTitle } from '../../cv-v2/render/blocks/section-titles';
import { SKILL_GROUP_LABELS } from './skill-groups';

/** Sanad's text-only adapter adds links, courses and activities to the read-only preset. */
export const LINKS_TITLE = Object.freeze({ ar: 'روابط', en: 'Links' });
export const ACTIVITIES_TITLE = Object.freeze({ ar: 'أنشطة وعضويات', en: 'Activities & Memberships' });
export const LANGUAGES_TITLE = Object.freeze({ ar: getSectionTitle('languages', 'ar'), en: getSectionTitle('languages', 'en') });
export const SKILLS_TITLE = Object.freeze({ ar: getSectionTitle('skills', 'ar'), en: getSectionTitle('skills', 'en') });
export const COURSES_TITLE = Object.freeze({ ar: getSectionTitle('courses', 'ar'), en: getSectionTitle('courses', 'en') });
export function presetLabels(lang: 'ar' | 'en'): string[] {
  return [...new Set([...CLASSIC_PROFESSIONAL.blocks.filter(b => !['awards', 'volunteer', 'interests'].includes(b.type))
    .map(b => getSectionTitle(b.type, lang)), getSectionTitle('courses', lang), ACTIVITIES_TITLE[lang], LINKS_TITLE[lang],
    ...Object.values(SKILL_GROUP_LABELS).map(label => label[lang])])].filter(Boolean);
}
