/**
 * Block registry — metadata for the editor's block library sidebar.
 *
 * This is the catalogue users see in the "Add Block" panel. Each entry is purely
 * metadata (label, icon, capabilities) — the actual render function lives in
 * src/lib/cv-v2/render/blocks/ (added in Phase 1).
 *
 * Adding a new block type:
 *   1. Add to BlockTypeSchema in schema/block.ts
 *   2. Add metadata here
 *   3. Add a render function in render/blocks/
 *   That's it. No template files to touch — the system is composition-driven.
 */

import type { BlockType } from '../schema/block';
import type { BilingualText } from '../schema/bilingual';

export interface BlockMetadata {
  type: BlockType;
  label: BilingualText;
  description: BilingualText;
  /** Lucide icon name (rendered in the block library) */
  icon: string;
  /** Can this block live in a narrow sidebar column? */
  sidebarCapable: boolean;
  /** Optional blocks don't appear in the default block list — users opt them in. */
  optional: boolean;
  /**
   * Can this block be added MORE THAN ONCE? Data-bound sections (experience,
   * skills…) map 1:1 to a Profile field, so they're added once and stay off the
   * "add" list afterwards. Layout blocks (custom-text, spacer, divider) carry
   * their own content, so a user can add several — e.g. multiple custom
   * sections each with its own title. Defaults to false when omitted.
   */
  repeatable?: boolean;
  /** Group key for the block library tabs (Core / GCC / Extras / Layout) */
  group: 'core' | 'extras' | 'gcc' | 'layout';
}

export const BLOCK_METADATA: Record<BlockType, BlockMetadata> = {
  // ===== CORE (every CV usually has these) =====
  'header': {
    type: 'header',
    label: { ar: 'الهيدر (الاسم والمسمى)', en: 'Header' },
    description: { ar: 'الاسم، المسمى الوظيفي، صورة، تواصل', en: 'Name, title, photo, contact' },
    icon: 'User',
    sidebarCapable: false,
    optional: false,
    group: 'core',
  },
  'summary': {
    type: 'summary',
    label: { ar: 'الملخص المهني', en: 'Professional Summary' },
    description: { ar: 'فقرة قصيرة عنك', en: 'Short paragraph about you' },
    icon: 'FileText',
    sidebarCapable: false,
    optional: false,
    group: 'core',
  },
  'experience': {
    type: 'experience',
    label: { ar: 'الخبرة العملية', en: 'Work Experience' },
    description: { ar: 'الوظائف السابقة والمسؤوليات', en: 'Past roles and responsibilities' },
    icon: 'Briefcase',
    sidebarCapable: false,
    optional: false,
    group: 'core',
  },
  'education': {
    type: 'education',
    label: { ar: 'التعليم', en: 'Education' },
    description: { ar: 'الشهادات الأكاديمية', en: 'Academic credentials' },
    icon: 'GraduationCap',
    sidebarCapable: true,
    optional: false,
    group: 'core',
  },
  'skills': {
    type: 'skills',
    label: { ar: 'المهارات', en: 'Skills' },
    description: { ar: 'المهارات التقنية والشخصية', en: 'Technical and soft skills' },
    icon: 'Wand2',
    sidebarCapable: true,
    optional: false,
    group: 'core',
  },
  'languages': {
    type: 'languages',
    label: { ar: 'اللغات', en: 'Languages' },
    description: { ar: 'اللغات ومستوى الإتقان', en: 'Languages and proficiency' },
    icon: 'Languages',
    sidebarCapable: true,
    optional: false,
    group: 'core',
  },

  // ===== EXTRAS (optional, opt-in) =====
  'certifications': {
    type: 'certifications',
    label: { ar: 'الشهادات والدورات', en: 'Certifications' },
    description: { ar: 'شهادات احترافية', en: 'Professional certificates' },
    icon: 'Award',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },
  'projects': {
    type: 'projects',
    label: { ar: 'المشاريع', en: 'Projects' },
    description: { ar: 'مشاريع متميزة عملت عليها', en: 'Standout projects' },
    icon: 'Folder',
    sidebarCapable: false,
    optional: true,
    group: 'extras',
  },
  'awards': {
    type: 'awards',
    label: { ar: 'الجوائز', en: 'Awards' },
    description: { ar: 'جوائز وتقديرات', en: 'Awards and recognition' },
    icon: 'Trophy',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },
  'volunteer': {
    type: 'volunteer',
    label: { ar: 'العمل التطوعي', en: 'Volunteering' },
    description: { ar: 'تجارب تطوعية', en: 'Volunteer work' },
    icon: 'Heart',
    sidebarCapable: false,
    optional: true,
    group: 'extras',
  },
  'interests': {
    type: 'interests',
    label: { ar: 'الاهتمامات', en: 'Interests' },
    description: { ar: 'اهتمامات شخصية', en: 'Personal interests' },
    icon: 'Star',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },
  'references': {
    type: 'references',
    label: { ar: 'المراجع', en: 'References' },
    description: { ar: 'جهات اتصال للتزكية', en: 'Reference contacts' },
    icon: 'Users',
    sidebarCapable: false,
    optional: true,
    group: 'extras',
  },
  'strengths': {
    type: 'strengths',
    label: { ar: 'نقاط القوة', en: 'Top Strengths' },
    description: { ar: 'أبرز نقاط قوتك مع أرقام', en: 'Top strengths backed by metrics' },
    icon: 'Zap',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },
  'publications': {
    type: 'publications',
    label: { ar: 'المنشورات والأبحاث', en: 'Publications' },
    description: { ar: 'أبحاث ومقالات منشورة', en: 'Published papers and articles' },
    icon: 'BookOpen',
    sidebarCapable: false,
    optional: true,
    group: 'extras',
  },
  'courses': {
    type: 'courses',
    label: { ar: 'الدورات التدريبية', en: 'Courses' },
    description: { ar: 'دورات تدريبية إضافية', en: 'Additional training courses' },
    icon: 'GraduationCap',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },
  'social-links': {
    type: 'social-links',
    label: { ar: 'روابط التواصل الاجتماعي', en: 'Social Profiles' },
    description: { ar: 'تويتر، Behance، Medium، ...', en: 'Twitter, Behance, Medium, etc.' },
    icon: 'Link',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },

  // ===== GCC (Saudi/Gulf specific — cveeez differentiator) =====
  'gcc-info': {
    type: 'gcc-info',
    label: { ar: 'البيانات الشخصية (الخليج)', en: 'GCC Personal Info' },
    description: {
      ar: 'الجنسية، الإقامة، التاريخ الهجري، الحالة الاجتماعية',
      en: 'Nationality, visa, Hijri date, marital status',
    },
    icon: 'IdCard',
    sidebarCapable: true,
    optional: true,
    group: 'gcc',
  },
  'portfolio-link': {
    type: 'portfolio-link',
    label: { ar: 'رابط البورتفوليو', en: 'Portfolio Link' },
    description: { ar: 'ربط بصفحة البورتفوليو', en: 'Link to your portfolio page' },
    icon: 'ExternalLink',
    sidebarCapable: true,
    optional: true,
    group: 'gcc',
  },

  // ===== LAYOUT (presentation primitives, no Profile dependency) =====
  'custom-text': {
    type: 'custom-text',
    label: { ar: 'نص مخصص', en: 'Custom Text' },
    description: { ar: 'فقرة حرة بدون ربط بالملف الشخصي', en: 'Free-form paragraph' },
    icon: 'Type',
    sidebarCapable: true,
    optional: true,
    repeatable: true,
    group: 'layout',
  },
  'spacer': {
    type: 'spacer',
    label: { ar: 'فاصل (مسافة)', en: 'Spacer' },
    description: { ar: 'مسافة فارغة', en: 'Empty space' },
    icon: 'Minus',
    sidebarCapable: true,
    optional: true,
    repeatable: true,
    group: 'layout',
  },
  'divider': {
    type: 'divider',
    label: { ar: 'خط فاصل', en: 'Divider' },
    description: { ar: 'خط فاصل أفقي', en: 'Horizontal line' },
    icon: 'Minus',
    sidebarCapable: true,
    optional: true,
    repeatable: true,
    group: 'layout',
  },
  'qr-code': {
    type: 'qr-code',
    label: { ar: 'رمز QR', en: 'QR Code' },
    description: {
      ar: 'رمز QR قابل للمسح لربط البورتفوليو / LinkedIn / بطاقة تواصل',
      en: 'Scannable QR linking to your portfolio / LinkedIn / vCard',
    },
    icon: 'QrCode',
    sidebarCapable: true,
    optional: true,
    group: 'extras',
  },
};

export function getBlockMetadata(type: BlockType): BlockMetadata {
  return BLOCK_METADATA[type];
}
