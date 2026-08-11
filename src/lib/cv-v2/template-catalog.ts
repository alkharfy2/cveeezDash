/**
 * cv-v2 template catalog — the data behind the public template gallery
 * (/cv-v2/templates).
 *
 * Two layers:
 *  1. BUILTIN_TEMPLATE_DEFAULTS — the 9 code-defined presets with their
 *     default Arabic/English name, tag, description, "suited for", etc.
 *     This is the source of truth shipped with the app.
 *  2. Firestore `cv-v2-template-meta/{id}` overrides — admins edit any field
 *     (name, price, tag, image, description, who-it-suits) and can add brand
 *     new custom entries. Merged on top of the defaults at request time.
 *
 * `basePreset` is what the editor actually loads when the user picks the
 * card ("Use this template"): built-ins map to themselves; a custom template
 * points at whichever of the 9 layouts the admin chose.
 */

import type { Block, Layout, PresetId, Theme } from './schema';
import { isBuiltinPreset } from './schema/document';
import { AVAILABLE_PRESET_IDS } from './presets';

/**
 * Optional full Document recipe stored on a custom template. When present,
 * picking this template seeds a brand-new Document with this exact
 * layout/theme/blocks — no longer just a metadata skin on top of a
 * built-in preset. When absent, the editor falls back to `basePreset`.
 */
export interface TemplateRecipe {
  layout: Layout;
  theme: Theme;
  blocks: Block[];
}

export interface TemplateMeta {
  /** Doc id. Built-ins use the PresetId; custom ones use `custom-<slug>`. */
  id: string;
  /**
   * What kind of document this template produces — drives gallery
   * tabs and the editor's block library. Defaults to 'cv' when absent
   * so the 13 existing CV templates don't need migration. Cover
   * letter templates carry `'cover-letter'` so the gallery can show
   * them in a separate tab and the editor can present cover-letter-
   * specific tooling (AI letter generator, etc.).
   */
  documentType?: 'cv' | 'cover-letter';
  /**
   * The base layout this template inherits from. For built-ins this is
   * itself; for customs it's whichever preset the admin cloned or chose
   * as a starting point. Used as the fallback when `recipe` is absent
   * and as the audit/paywall key (paid customs inherit their base's gate).
   */
  basePreset: PresetId;
  /** true → one of the 9 shipped presets; false → admin-created. */
  builtin: boolean;
  nameAr: string;
  nameEn: string;
  tagAr?: string;
  tagEn?: string;
  descriptionAr: string;
  descriptionEn: string;
  /** Comma-separated audience chips ("يناسب مين"). */
  suitedForAr: string;
  suitedForEn: string;
  /** Display-only for now (no paywall enforcement yet). */
  paid: boolean;
  price?: number;
  currency: string;
  /** Admin-uploaded image URLs. Absent → the auto-generated preview is used. */
  imageArUrl?: string;
  imageEnUrl?: string;
  hidden: boolean;
  order: number;
  /** Tailwind bg-* class for the card header band fallback. */
  color: string;
  /** Layout chip shown on the gallery card (Arabic copy). */
  layoutLabel: string;
  /**
   * English layout chip. Optional — legacy/Firestore custom templates may
   * lack it; the gallery falls back to `layoutLabel` (Arabic) when absent.
   */
  layoutLabelEn?: string;
  /**
   * Full Document recipe (layout + theme + blocks). Optional — when present,
   * a CV created from this template loads this recipe verbatim. Absent on
   * the 9 built-ins (they already live in code) and on legacy custom
   * entries that only override metadata.
   */
  recipe?: TemplateRecipe;
  /**
   * Curated "vibe" tags — multi-select chips that let admins find related
   * templates fast as the catalog grows past 20+. Independent from
   * suitedFor (which is audience-facing). Common values: bold, creative,
   * corporate, elegant, soft, tech, formal, minimal.
   */
  vibes?: string[];
  /**
   * Public gallery grouping — ATS / Creative / Canadian. The founder-facing
   * gallery splits CVs into these three tabs. A template can belong to more
   * than one (a clean single-column layout is both ATS-safe AND a fine base
   * for a Canadian résumé, where the user omits photo + personal info).
   * Absent → the DEFAULT_TEMPLATE_CATEGORIES map is used (see below); admin
   * overrides win.
   */
  categories?: TemplateCategory[];
  /**
   * Lifecycle status. `published` (default) shows in the public gallery.
   * `draft` is admin-only WIP; `archived` hides without deletion so the
   * recipe + analytics history stay queryable.
   */
  status?: 'draft' | 'published' | 'archived';
  /**
   * ISO timestamp of the last successful save through the admin editor.
   * Drives the "recently edited" sort and the "edited 3 days ago" hint
   * on each card.
   */
  lastEditedAt?: string;
}

/** Canonical list of vibe chips — keep in sync with the admin filter UI. */
export const TEMPLATE_VIBES = [
  'bold',
  'creative',
  'corporate',
  'elegant',
  'soft',
  'tech',
  'formal',
  'minimal',
] as const;
export type TemplateVibe = typeof TEMPLATE_VIBES[number];

export const TEMPLATE_VIBE_LABELS: Record<TemplateVibe, { ar: string; en: string }> = {
  bold: { ar: 'جريء', en: 'Bold' },
  creative: { ar: 'إبداعي', en: 'Creative' },
  corporate: { ar: 'مؤسسي', en: 'Corporate' },
  elegant: { ar: 'أنيق', en: 'Elegant' },
  soft: { ar: 'هادئ', en: 'Soft' },
  tech: { ar: 'تقني', en: 'Tech' },
  formal: { ar: 'رسمي', en: 'Formal' },
  minimal: { ar: 'بسيط', en: 'Minimal' },
};

/**
 * Public gallery categories — the three founder-facing groups. ATS = clean,
 * single-column, parser-safe. Creative = design-forward (color, columns,
 * decorations). Canadian = ATS-safe layouts suitable for a Canadian résumé
 * (no photo, no personal/marital info — guidance shown in the gallery tab).
 */
export const TEMPLATE_CATEGORIES = ['ats', 'creative', 'canadian'] as const;
export type TemplateCategory = typeof TEMPLATE_CATEGORIES[number];

export const TEMPLATE_CATEGORY_LABELS: Record<TemplateCategory, { ar: string; en: string }> = {
  ats: { ar: 'ATS', en: 'ATS' },
  creative: { ar: 'إبداعي', en: 'Creative' },
  canadian: { ar: 'كندي', en: 'Canadian' },
};

/**
 * Default ATS/Creative/Canadian grouping for the built-ins, keyed by template
 * id. Lives here (not inline on each entry) so we group all 17 templates in
 * one readable place without 17 edits. A template can sit in more than one
 * group. Admin `categories` overrides win; anything unmapped → ['ats'].
 */
const DEFAULT_TEMPLATE_CATEGORIES: Record<string, TemplateCategory[]> = {
  // ATS-safe + Canadian-suitable (single column, photo optional, neutral)
  'classic-professional': ['ats', 'canadian'],
  'minimal-pro': ['ats', 'canadian'],
  'executive': ['ats', 'canadian'],
  'academic': ['ats', 'canadian'],
  // ATS-only (formal / region-specific)
  'executive-bars': ['ats'],
  'saudi-formal': ['ats'],
  // eu-format uses a two-column sidebar-left layout (not single-column), so it
  // doesn't belong in the ATS group (which promises single-column parser-safe).
  'eu-format': ['creative'],
  // Creative / design-forward
  'modern-two-column': ['creative'],
  'tech-startup': ['creative'],
  'creative': ['creative'],
  'creative-modern': ['creative'],
  'rose-soft': ['creative'],
  'side-stripe-blue': ['creative'],
  'trio-corporate': ['creative'],
  'portfolio-grid': ['creative'],
  'split-magazine': ['creative'],
  'monaco-elite': ['creative'],
};

/** Resolve a template's gallery categories: admin override → default map → ['ats']. */
export function getTemplateCategories(
  t: Pick<TemplateMeta, 'id' | 'categories'>,
): TemplateCategory[] {
  if (t.categories && t.categories.length) return t.categories;
  return DEFAULT_TEMPLATE_CATEGORIES[t.id] ?? ['ats'];
}

/** Fields an admin may edit/override via the API. */
export type TemplateMetaPatch = Partial<
  Omit<TemplateMeta, 'id' | 'builtin'>
> & { id: string };

export const BUILTIN_TEMPLATE_DEFAULTS: TemplateMeta[] = [
  {
    id: 'classic-professional',
    basePreset: 'classic-professional',
    builtin: true,
    nameAr: 'كلاسيكي احترافي',
    nameEn: 'Classic Professional',
    tagAr: 'الأكثر شهرة',
    tagEn: 'Most popular',
    descriptionAr:
      'القالب الأكثر شيوعاً — تصميم نظيف ومناسب لكل المجالات تقريباً. ATS-friendly بدرجة عالية.',
    descriptionEn:
      'The most common template — a clean design that fits almost any field. Highly ATS-friendly.',
    suitedForAr: 'عام, إداري, مالي, مبيعات',
    suitedForEn: 'General, Admin, Finance, Sales',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 1,
    color: 'bg-cvteal-500',
    layoutLabel: 'عمود واحد',
    layoutLabelEn: 'Single column',
  },
  {
    id: 'modern-two-column',
    basePreset: 'modern-two-column',
    builtin: true,
    nameAr: 'حديث عمودين',
    nameEn: 'Modern Two-column',
    descriptionAr:
      'sidebar للمعلومات الأساسية + main column للخبرات. مثالي لو عندك محتوى كثيف.',
    descriptionEn:
      'A sidebar for key info + a main column for experience. Ideal for content-heavy CVs.',
    suitedForAr: 'مهندسين, مديرين, استشاريين',
    suitedForEn: 'Engineers, Managers, Consultants',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 2,
    color: 'bg-cvteal-500',
    layoutLabel: 'عمودين',
    layoutLabelEn: 'Two columns',
  },
  {
    id: 'executive',
    basePreset: 'executive',
    builtin: true,
    nameAr: 'تنفيذي',
    nameEn: 'Executive',
    descriptionAr: 'لمناصب القيادة والإدارة العليا. يركّز على الإنجازات والـ KPIs.',
    descriptionEn: 'For leadership & senior management. Focuses on achievements and KPIs.',
    suitedForAr: 'CEO, CFO, مدير عام',
    suitedForEn: 'CEO, CFO, GM',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 3,
    color: 'bg-gray-800',
    layoutLabel: 'عمود واحد',
    layoutLabelEn: 'Single column',
  },
  {
    id: 'saudi-formal',
    basePreset: 'saudi-formal',
    builtin: true,
    nameAr: 'سعودي رسمي',
    nameEn: 'Saudi Formal',
    descriptionAr:
      'مصمم لمتطلبات الجهات الحكومية والشركات السعودية. يدعم الجنسية، الإقامة، التاريخ الهجري.',
    descriptionEn:
      'Built for Saudi government & corporate requirements. Supports nationality, iqama, Hijri dates.',
    suitedForAr: 'حكومي, منشآت سعودية, أرامكو',
    suitedForEn: 'Government, Saudi firms, Aramco',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 4,
    color: 'bg-emerald-600',
    layoutLabel: 'عمود واحد + GCC Info',
    layoutLabelEn: 'Single column + GCC info',
  },
  {
    id: 'tech-startup',
    basePreset: 'tech-startup',
    builtin: true,
    nameAr: 'تك ستارت أب',
    nameEn: 'Tech Startup',
    descriptionAr:
      'حديث وغير تقليدي. للمبرمجين والمهنيين في الـ tech. يبرز الـ stack والمشاريع.',
    descriptionEn:
      'Modern & unconventional. For developers and tech professionals. Highlights stack & projects.',
    suitedForAr: 'Software, Data, Product',
    suitedForEn: 'Software, Data, Product',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 5,
    color: 'bg-indigo-600',
    layoutLabel: 'sidebar + main',
    layoutLabelEn: 'Sidebar + main',
  },
  {
    id: 'academic',
    basePreset: 'academic',
    builtin: true,
    nameAr: 'أكاديمي',
    nameEn: 'Academic',
    descriptionAr:
      'للباحثين والمتقدمين للدراسات العليا. يوسّع section الـ Publications والـ Awards.',
    descriptionEn:
      'For researchers & grad-school applicants. Expands the Publications and Awards sections.',
    suitedForAr: 'Academic, Research, PhD',
    suitedForEn: 'Academic, Research, PhD',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 6,
    color: 'bg-indigo-500',
    layoutLabel: 'عمود واحد',
    layoutLabelEn: 'Single column',
  },
  {
    id: 'creative',
    basePreset: 'creative',
    builtin: true,
    nameAr: 'إبداعي',
    nameEn: 'Creative',
    descriptionAr:
      'تصميم مع نظام ألوان مميز. للمصممين والمبدعين. portfolio link في الـ header.',
    descriptionEn:
      'A design with a distinctive color system. For designers & creatives. Portfolio link in the header.',
    suitedForAr: 'Design, Marketing, Art',
    suitedForEn: 'Design, Marketing, Art',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 7,
    color: 'bg-rose-500',
    layoutLabel: 'sidebar + main',
    layoutLabelEn: 'Sidebar + main',
  },
  {
    id: 'creative-modern',
    basePreset: 'creative-modern',
    builtin: true,
    nameAr: 'إبداعي حديث',
    nameEn: 'Creative Modern',
    tagAr: 'مصمم بالكامل',
    tagEn: 'Designed',
    descriptionAr:
      'تصميم متكامل بـ sidebar داكن، header موجي، صورة دائرية بحلقة برتقالية، وعناوين أقسام ملوّنة. يستخدم نظام الـ decorations الجديد.',
    descriptionEn:
      'A fully designed layout — dark sidebar, wave header, circular photo with an orange ring, and styled section titles. Uses the new decorations system.',
    suitedForAr: 'مصممين, مسوّقين, محتوى',
    suitedForEn: 'Designers, Marketing, Content',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 8,
    color: 'bg-slate-900',
    layoutLabel: 'sidebar + decorations',
    layoutLabelEn: 'Sidebar + decorations',
  },
  {
    id: 'executive-bars',
    basePreset: 'executive-bars',
    builtin: true,
    nameAr: 'تنفيذي بأشرطة',
    nameEn: 'Executive Bars',
    tagAr: 'مصمم',
    tagEn: 'Designed',
    descriptionAr:
      'أشرطة سوداء بعرض الصفحة على كل عنوان قسم — تباين عالي ومسح سريع. مثالي للمناصب الرسمية والحكومية.',
    descriptionEn:
      'Full-width black bars on every section title — high contrast, fast scan. Ideal for formal and government roles.',
    suitedForAr: 'تنفيذي, حكومي, إداري',
    suitedForEn: 'Executive, Government, Admin',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 10,
    color: 'bg-black',
    layoutLabel: 'عمود واحد + أشرطة',
    layoutLabelEn: 'Single column + bars',
  },
  {
    id: 'rose-soft',
    basePreset: 'rose-soft',
    builtin: true,
    nameAr: 'وردي ناعم',
    nameEn: 'Rose Soft',
    tagAr: 'ناعم',
    tagEn: 'Soft',
    descriptionAr:
      'لوحة ألوان وردية دافئة، صورة مربعة بحواف مدوّرة، header منحني، sidebar بلون باستيل. للأدوار الإدارية والإبداعية.',
    descriptionEn:
      'Warm rose palette, rounded-square photo, curved header, pastel sidebar. For admin and creative-adjacent roles.',
    suitedForAr: 'محاسبة, إدارية, تسويق',
    suitedForEn: 'Accounting, Admin, Marketing',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 11,
    color: 'bg-pink-300',
    layoutLabel: 'sidebar-left + soft',
    layoutLabelEn: 'Left sidebar + soft',
  },
  {
    id: 'side-stripe-blue',
    basePreset: 'side-stripe-blue',
    builtin: true,
    nameAr: 'شريط جانبي أزرق',
    nameEn: 'Side Stripe Blue',
    tagAr: 'محترف',
    tagEn: 'Refined',
    descriptionAr:
      'شريط رفيع داكن بطول الصفحة على الحافة، عناوين بشريط جانبي ملوّن، تخطيط بعمودين متساويين. للمصوّرين والمعماريين.',
    descriptionEn:
      'A thin vertical accent stripe runs full-height down the page edge, with bar-style section titles in a two-column layout. For photographers and architects.',
    suitedForAr: 'مصوّر, معماري, فنون',
    suitedForEn: 'Photography, Architecture, Arts',
    paid: true,
    price: 99,
    currency: 'ج.م',
    hidden: false,
    order: 12,
    color: 'bg-slate-700',
    layoutLabel: 'عمودين + شريط',
    layoutLabelEn: 'Two columns + stripe',
  },
  {
    id: 'minimal-pro',
    basePreset: 'minimal-pro',
    builtin: true,
    nameAr: 'بسيط احترافي',
    nameEn: 'Minimal Pro',
    tagAr: 'متوافق ATS',
    tagEn: 'ATS-safe',
    descriptionAr:
      'أنيق وبسيط. يركّز كل الانتباه على المحتوى. الأفضل لمن يعرف ما يريده.',
    descriptionEn:
      'Elegant and minimal. Puts all attention on the content. Best for those who know what they want.',
    suitedForAr: 'Pro, Senior, Consultants',
    suitedForEn: 'Pro, Senior, Consultants',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 8,
    color: 'bg-gray-500',
    layoutLabel: 'عمود واحد',
    layoutLabelEn: 'Single column',
  },
  {
    id: 'eu-format',
    basePreset: 'eu-format',
    builtin: true,
    nameAr: 'صيغة أوروبية',
    nameEn: 'EU Format',
    descriptionAr:
      'صيغة Europass للوظائف الأوروبية. حقول قياسية ومتعارف عليها في الـ EU.',
    descriptionEn:
      'Europass-style format for European jobs. Standard fields recognized across the EU.',
    suitedForAr: 'EU jobs, Erasmus, International',
    suitedForEn: 'EU jobs, Erasmus, International',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 9,
    color: 'bg-blue-600',
    layoutLabel: 'عمود واحد',
    layoutLabelEn: 'Single column',
  },
  // ── Cover Letter starter templates (3) ─────────────────────────
  // Each shares its basePreset with a CV template so the same render
  // engine handles both. The documentType: 'cover-letter' tag drives
  // the gallery tab + filters out CV-only blocks in the editor (the
  // builder's section list still works because it reads from
  // BLOCK_METADATA — cover letters use summary + custom-text + a
  // closing custom-text, which are all in the existing registry).
  {
    id: 'cl-formal',
    basePreset: 'classic-professional',
    builtin: true,
    documentType: 'cover-letter',
    nameAr: 'خطاب رسمي',
    nameEn: 'Formal Cover Letter',
    tagAr: 'كلاسيكي',
    tagEn: 'Classic',
    descriptionAr:
      'خطاب تغطية كلاسيكي بعمود واحد، نص متّزن، مناسب للوظائف الحكومية والشركات التقليدية.',
    descriptionEn:
      'Classic single-column cover letter with balanced typography. Best for government and traditional corporate roles.',
    suitedForAr: 'حكومي, تنفيذي, إداري',
    suitedForEn: 'Government, Executive, Admin',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 100,
    color: 'bg-slate-700',
    layoutLabel: 'خطاب — عمود واحد',
    layoutLabelEn: 'Letter — single column',
  },
  {
    id: 'cl-modern',
    basePreset: 'creative-modern',
    builtin: true,
    documentType: 'cover-letter',
    nameAr: 'خطاب حديث',
    nameEn: 'Modern Cover Letter',
    tagAr: 'مصمم',
    tagEn: 'Designed',
    descriptionAr:
      'خطاب تغطية مع header موجي + لمسات لون. للأدوار الإبداعية والتقنية والتسويقية.',
    descriptionEn:
      'Cover letter with a wave header and accent splashes. For creative, tech, and marketing roles.',
    suitedForAr: 'إبداعي, تسويق, تقني',
    suitedForEn: 'Creative, Marketing, Tech',
    paid: true,
    price: 49,
    currency: 'ج.م',
    hidden: false,
    order: 101,
    color: 'bg-cvteal-600',
    layoutLabel: 'خطاب — مصمم',
    layoutLabelEn: 'Letter — designed',
  },
  {
    id: 'cl-minimal',
    basePreset: 'minimal-pro',
    builtin: true,
    documentType: 'cover-letter',
    nameAr: 'خطاب بسيط',
    nameEn: 'Minimal Cover Letter',
    tagAr: 'بسيط',
    tagEn: 'Minimal',
    descriptionAr:
      'خطاب تغطية بأنقى صورة ممكنة — typography فقط، بدون decoration. للذين يعرفون ما يريدون.',
    descriptionEn:
      'A pure-typography cover letter — no decoration, just signal. For people who know what they want.',
    suitedForAr: 'محترفين, مستشارين, senior',
    suitedForEn: 'Pro, Consultants, Senior',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 102,
    color: 'bg-gray-600',
    layoutLabel: 'خطاب — أنيق',
    layoutLabelEn: 'Letter — elegant',
  },
  // ── Hybrid-layout presets (Day 5-6, 2026-05-22) ───────────────────
  // 4 new presets demonstrating the three-column + grid-4 layouts that
  // shipped today. Admins can clone these and tweak — they prove the
  // engine handles the new layouts end-to-end, and they fill the
  // visual-diversity gap the owner flagged.
  {
    id: 'trio-corporate',
    basePreset: 'trio-corporate',
    builtin: true,
    nameAr: 'تريو مؤسسي',
    nameEn: 'Trio Corporate',
    tagAr: 'جديد',
    tagEn: 'New',
    descriptionAr:
      '٣ أعمدة: شريط جانبي ضيق للمهارات + main للخبرات + extras للشهادات. كثيف، قابل للمسح، كل قسم ظاهر.',
    descriptionEn:
      'Three columns: narrow skills sidebar + main experience + extras for credentials. Dense, scannable, every section above the fold.',
    suitedForAr: 'استشاريين, مدراء, تنفيذي',
    suitedForEn: 'Consultants, Managers, Executives',
    paid: true,
    price: 119,
    currency: 'ج.م',
    hidden: false,
    order: 20,
    color: 'bg-slate-700',
    layoutLabel: '٣ أعمدة',
    layoutLabelEn: 'Three columns',
    vibes: ['corporate', 'formal'],
    status: 'published',
  },
  {
    id: 'portfolio-grid',
    basePreset: 'portfolio-grid',
    builtin: true,
    nameAr: 'شبكة البورتفوليو',
    nameEn: 'Portfolio Grid',
    tagAr: 'جديد',
    tagEn: 'New',
    descriptionAr:
      'شبكة ٢×٢ من البطاقات تحت هيدر بعرض الصفحة. مثالي للمصممين ومدراء المنتج اللي بيقدّموا شخصية بصرية.',
    descriptionEn:
      '2×2 grid of cards beneath a full-width header. Perfect for designers and product managers presenting a visual brand.',
    suitedForAr: 'تصميم, منتج, إبداعي',
    suitedForEn: 'Design, Product, Creative',
    paid: true,
    price: 119,
    currency: 'ج.م',
    hidden: false,
    order: 21,
    color: 'bg-purple-600',
    layoutLabel: 'شبكة 2×2',
    layoutLabelEn: '2×2 grid',
    vibes: ['creative', 'bold'],
    status: 'published',
  },
  {
    id: 'split-magazine',
    basePreset: 'split-magazine',
    builtin: true,
    nameAr: 'سبليت ماغازين',
    nameEn: 'Split Magazine',
    tagAr: 'تحريري',
    tagEn: 'Editorial',
    descriptionAr:
      '٣ أعمدة بطباعة serif: index جانبي + خبرات في المنتصف + شهادات على اليمين. شكل مجلة لا شكل ديك.',
    descriptionEn:
      'Three-column serif spread: side index + center narrative + right credentials. Magazine spread, not corporate deck.',
    suitedForAr: 'محررين, صحفيين, اتصالات',
    suitedForEn: 'Editors, Journalists, Comms',
    paid: true,
    price: 119,
    currency: 'ج.م',
    hidden: false,
    order: 22,
    color: 'bg-rose-700',
    layoutLabel: '٣ أعمدة — تحريري',
    layoutLabelEn: 'Three columns — editorial',
    vibes: ['elegant', 'soft'],
    status: 'published',
  },
  {
    id: 'monaco-elite',
    basePreset: 'monaco-elite',
    builtin: true,
    nameAr: 'موناكو إيليت',
    nameEn: 'Monaco Elite',
    tagAr: 'فاخر',
    tagEn: 'Luxury',
    descriptionAr:
      'شبكة ٢×٢ بلون أسود-ذهبي. كل قسم بطاقة بحدّ ذهبي. للعلامات الشخصية الفاخرة.',
    descriptionEn:
      '2×2 grid in a black-and-gold palette. Each section a gold-trimmed card. For luxury personal brands.',
    suitedForAr: 'برند, ضيافة, تنفيذي',
    suitedForEn: 'Branding, Hospitality, Executive',
    paid: true,
    price: 149,
    currency: 'ج.م',
    hidden: false,
    order: 23,
    color: 'bg-black',
    layoutLabel: 'شبكة 2×2 — فاخر',
    layoutLabelEn: '2×2 grid — luxury',
    vibes: ['elegant', 'bold'],
    status: 'published',
  },
  // ── New presets (2026-07-04) ──────────────────────────────────────
  {
    id: 'canadian-clean',
    basePreset: 'canadian-clean',
    builtin: true,
    nameAr: 'كندي نظيف',
    nameEn: 'Canadian Clean',
    tagAr: 'ATS',
    tagEn: 'ATS',
    descriptionAr:
      'عمود واحد نظيف متوافق مع أنظمة التوظيف — بدون صورة أو معلومات شخصية، مثالي للسوق الكندي.',
    descriptionEn:
      'Clean single-column, ATS-safe — omit the photo and personal info. Ideal for the Canadian market.',
    suitedForAr: 'كندا, هجرة, عام',
    suitedForEn: 'Canada, Immigration, General',
    paid: false,
    currency: 'ج.م',
    hidden: false,
    order: 14,
    color: 'bg-slate-500',
    layoutLabel: 'عمود واحد',
    layoutLabelEn: 'Single column',
    vibes: ['minimal', 'formal'],
    categories: ['ats', 'canadian'],
    status: 'published',
  },
  {
    id: 'bilingual-diplomat',
    basePreset: 'bilingual-diplomat',
    builtin: true,
    nameAr: 'دبلوماسي ثنائي اللغة',
    nameEn: 'Bilingual Diplomat',
    tagAr: 'عربي/إنجليزي',
    tagEn: 'AR/EN',
    descriptionAr:
      'تخطيط عربي-إنجليزي جنبًا إلى جنب في صفحة واحدة بطباعة كلاسيكية رسمية. للجهات الحكومية والمنظمات الدولية.',
    descriptionEn:
      'Arabic and English side-by-side on one page in a formal serif. For government bodies and international organizations.',
    suitedForAr: 'حكومي, منظمات دولية, دبلوماسي',
    suitedForEn: 'Government, NGO, Diplomatic',
    paid: true,
    price: 119,
    currency: 'ج.م',
    hidden: false,
    order: 27,
    color: 'bg-blue-800',
    layoutLabel: 'عربي/إنجليزي جنبًا لجنب',
    layoutLabelEn: 'Arabic/English side-by-side',
    vibes: ['formal', 'elegant'],
    categories: ['creative'],
    status: 'published',
  },
  {
    id: 'editorial-gazette',
    basePreset: 'editorial-gazette',
    builtin: true,
    nameAr: 'إيديتوريال جازيت',
    nameEn: 'Editorial Gazette',
    tagAr: 'تحريري',
    tagEn: 'Editorial',
    descriptionAr:
      '٣ أعمدة بطباعة serif ونقاط شرطة — إحساس جريدة تحريرية. للمحررين والصحفيين ومحترفي الاتصال.',
    descriptionEn:
      'Three-column serif spread with dash bullets — an editorial newspaper feel. For editors, journalists, and comms pros.',
    suitedForAr: 'تحرير, صحافة, اتصال',
    suitedForEn: 'Editing, Journalism, Comms',
    paid: true,
    price: 119,
    currency: 'ج.م',
    hidden: false,
    order: 28,
    color: 'bg-stone-600',
    layoutLabel: '٣ أعمدة — تحريري',
    layoutLabelEn: 'Three columns — editorial',
    vibes: ['elegant', 'minimal'],
    categories: ['creative'],
    status: 'published',
  },
  {
    id: 'night-onyx',
    basePreset: 'night-onyx',
    builtin: true,
    nameAr: 'نايت أونكس',
    nameEn: 'Night Onyx',
    tagAr: 'فاخر داكن',
    tagEn: 'Dark Luxury',
    descriptionAr:
      'كانفس داكن بلمسات ذهبية — سيرة تنفيذية فاخرة تتميّز وسط القوالب الفاتحة. عمود واحد.',
    descriptionEn:
      'A dark canvas with gold accents — a luxury executive résumé that stands out among light templates. Single column.',
    suitedForAr: 'تنفيذي, برند شخصي, فاخر',
    suitedForEn: 'Executive, Personal brand, Luxury',
    paid: true,
    price: 149,
    currency: 'ج.م',
    hidden: false,
    order: 29,
    color: 'bg-black',
    layoutLabel: 'عمود واحد — داكن',
    layoutLabelEn: 'Single column — dark',
    vibes: ['bold', 'elegant'],
    categories: ['creative'],
    status: 'published',
  },
];

/**
 * Pro-only preset ids, derived from the built-in `paid` flags above.
 * Default Pro set = the four design-forward layouts (modern-two-column,
 * executive, tech-startup, creative); the ATS/standard five stay free.
 * Admins can change `paid` per template via the Firestore meta override —
 * but the server paywall gate (render-pdf) uses THIS built-in default as the
 * authoritative source so a free user can never export a Pro template clean.
 */
export const PAID_PRESET_IDS: ReadonlySet<string> = new Set(
  BUILTIN_TEMPLATE_DEFAULTS.filter((t) => t.paid).map((t) => t.basePreset),
);

/** True if the given preset is Pro-only and needs the `premium_templates` entitlement. */
export function isPaidPreset(presetId: string | undefined | null): boolean {
  return presetId != null && PAID_PRESET_IDS.has(presetId);
}

/** Comma/Arabic-comma separated → trimmed non-empty chips. */
export function splitChips(s: string | undefined): string[] {
  return (s || '')
    .split(/[,،]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Sanitize + clamp an admin patch onto a base/default record. */
export function mergeTemplateMeta(
  base: TemplateMeta,
  patch: TemplateMetaPatch | Partial<TemplateMeta>,
): TemplateMeta {
  const next: TemplateMeta = { ...base };
  const str = (v: unknown, fallback: string) =>
    typeof v === 'string' && v.trim() ? v.trim() : fallback;

  next.nameAr = str(patch.nameAr, base.nameAr);
  next.nameEn = str(patch.nameEn, base.nameEn);
  next.tagAr = patch.tagAr !== undefined ? String(patch.tagAr || '').trim() || undefined : base.tagAr;
  next.tagEn = patch.tagEn !== undefined ? String(patch.tagEn || '').trim() || undefined : base.tagEn;
  next.descriptionAr = str(patch.descriptionAr, base.descriptionAr);
  next.descriptionEn = str(patch.descriptionEn, base.descriptionEn);
  next.suitedForAr = str(patch.suitedForAr, base.suitedForAr);
  next.suitedForEn = str(patch.suitedForEn, base.suitedForEn);
  next.paid = typeof patch.paid === 'boolean' ? patch.paid : base.paid;
  next.price =
    patch.price === undefined
      ? base.price
      : Number.isFinite(Number(patch.price)) && Number(patch.price) > 0
        ? Math.round(Number(patch.price))
        : undefined;
  next.currency = str(patch.currency, base.currency);
  next.imageArUrl =
    patch.imageArUrl !== undefined
      ? String(patch.imageArUrl || '').trim() || undefined
      : base.imageArUrl;
  next.imageEnUrl =
    patch.imageEnUrl !== undefined
      ? String(patch.imageEnUrl || '').trim() || undefined
      : base.imageEnUrl;
  next.hidden = typeof patch.hidden === 'boolean' ? patch.hidden : base.hidden;
  next.order = Number.isFinite(Number(patch.order)) ? Number(patch.order) : base.order;
  if (!base.builtin) {
    // Custom entries: admin may also re-point the base layout.
    if (patch.basePreset && AVAILABLE_PRESET_IDS.includes(patch.basePreset)) {
      next.basePreset = patch.basePreset;
    }
  }
  // Recipe: admin-authored full Document recipe. Pass through verbatim —
  // server-side write path validates against the Document schema before
  // persisting, so we trust the read here. `null` clears the recipe and
  // makes the template fall back to its basePreset.
  if (patch.recipe !== undefined) {
    next.recipe = patch.recipe ?? undefined;
  }
  // documentType (cv vs cover-letter) — admin can switch a template
  // between the two via the editor UI. Unknown values fall through to
  // the existing value (or undefined ⇒ default 'cv' at read sites).
  if (patch.documentType === 'cv' || patch.documentType === 'cover-letter') {
    next.documentType = patch.documentType;
  }
  // Carry through the admin-curated lifecycle/metadata fields. Without these
  // the merge silently drops what the admin saved on read, which is why the
  // gallery never saw vibes/status/lastEditedAt edits stick.
  if (Array.isArray(patch.vibes)) next.vibes = patch.vibes;
  if (Array.isArray(patch.categories)) {
    const allowed = patch.categories.filter((c): c is TemplateCategory =>
      (TEMPLATE_CATEGORIES as readonly string[]).includes(c),
    );
    next.categories = allowed.length ? allowed : undefined;
  }
  if (
    patch.status === 'draft' ||
    patch.status === 'published' ||
    patch.status === 'archived'
  ) {
    next.status = patch.status;
  }
  if (typeof patch.lastEditedAt === 'string') next.lastEditedAt = patch.lastEditedAt;
  return next;
}

/**
 * Resolve a TemplateMeta to a (layout, theme, blocks) triple that can be
 * spliced into a new Document. If the template carries a full recipe we
 * use it verbatim — that's how admin-authored layouts ship. Otherwise we
 * fall back to the built-in preset the meta inherits from.
 *
 * `basePresetDoc` is the resolved built-in Document (caller passes
 * `getPreset(meta.basePreset)` — kept synchronous so this helper has no
 * import dependency on the presets module).
 */
export function resolveTemplateRecipe(
  meta: TemplateMeta | undefined,
  basePresetDoc: { layout: Layout; theme: Theme; blocks: Block[] },
): TemplateRecipe {
  if (meta?.recipe) {
    return {
      layout: meta.recipe.layout,
      theme: meta.recipe.theme,
      blocks: meta.recipe.blocks,
    };
  }
  return {
    layout: basePresetDoc.layout,
    theme: basePresetDoc.theme,
    blocks: basePresetDoc.blocks,
  };
}
