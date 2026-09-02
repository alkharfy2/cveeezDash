/**
 * DOCX builder — turns a cv-v2 Profile + Document into a Word .docx
 * Buffer, using the `docx` npm library programmatically (no .docx
 * template file required — we author the structure in JS).
 *
 * Design philosophy: DOCX export is for **ATS submission**, NOT for
 * design. We deliberately skip every decoration the visual render
 * engine supports (wave headers, dark sidebars, pill section titles,
 * decorative SVG, QR codes…) because:
 *
 *   - ATS parsers fail on tables, multi-column layouts, SVG, shapes
 *   - The DOCX has a 98% parse rate per Jobscan when it's plain
 *     single-column text — closer to 60% the moment you add a table
 *   - The user already gets the beautiful version via PDF; this is
 *     the "submit to Workday" companion
 *
 * STRUCTURE FIDELITY: while the VISUAL treatment is dropped, the SECTION
 * ORDER and per-block custom titles are honored — the builder walks the
 * document's ordered visible block list (not a hardcoded section order) and
 * pulls each heading from block.style.customTitle when set, so a CV the user
 * reordered / renamed in the editor exports the same structure to Word.
 *
 * Layout: single column, default 1in margins, 11pt Cairo for Arabic
 * and Calibri-equivalent for English. Section headings 14pt bold.
 * Names 22pt. Job title 14pt. Body 11pt. Bullets via real Word
 * numbering (not ASCII bullets — proper docx ListItem so paste-into-
 * Word users get a real list).
 *
 * The function returns a Buffer ready to stream as
 * `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document`.
 */

import {
  Document as DocxDocument,
  ExternalHyperlink,
  Footer,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  LevelFormat,
  TabStopType,
  type IRunOptions,
  type ParagraphChild,
} from 'docx';
import type { Block, BlockType, Profile, Document as CvDocument } from '../../schema';
import { pickBilingual } from '../../schema/bilingual';
import { formatDateRange, formatMonthYear } from '../blocks/date-utils';

const COLORS = {
  // Single-color palette — DOCX is ATS-targeted, so we use a dark
  // teal accent ONLY on headings (still 100% ATS-parseable; just
  // less visually flat than pure black). Body stays black.
  heading: '0F766E', // cvteal-700
  body: '0F172A',
  muted: '64748B',
};

const SIZES = {
  name: 44,       // 22pt (docx uses half-points)
  jobTitle: 28,   // 14pt
  sectionHeading: 28, // 14pt
  body: 22,       // 11pt
  small: 18,      // 9pt
};

const FONTS = {
  arabic: 'Cairo',
  latin: 'Calibri',
};

// Page geometry in twips (1440/inch). A4 = 210×297mm → 11906×16838; Letter =
// 8.5×11in → 12240×15840. The doc previously ALWAYS shipped Word's default
// Letter sheet (F16) — now the section page size follows the document's own
// pageSettings (A4 default, matching the PDF pipeline).
const PAGE_TWIPS = {
  a4: { width: 11906, height: 16838 },
  letter: { width: 12240, height: 15840 },
} as const;
const PAGE_MARGIN_TWIPS = 1080; // 0.75in — ATS-friendly per 2026 Jobscan guidance

// Right tab-stop position = content width (page width minus the two margins).
// Used to pin dates to the far edge on the title/date line so they don't land
// at Word's arbitrary default 720-twip tab grid (F28). Set per-build from the
// actual page size (same synchronous-build contract as docIsRtl below).
let tabRightPos = PAGE_TWIPS.a4.width - 2 * PAGE_MARGIN_TWIPS;

/** Does this string contain Arabic script? (0600-06FF and supplemental.) */
function hasArabic(text: string): boolean {
  return /[؀-ۿ]/.test(text);
}

/** Pick the right font based on whether a string contains Arabic. */
function fontFor(text: string): string {
  return hasArabic(text) ? FONTS.arabic : FONTS.latin;
}

/**
 * COMPLEX-SCRIPT run properties for Arabic text. This is what stops Word
 * printing an Arabic name backwards.
 *
 * Word does not infer run direction from the characters. A run with no
 * `<w:rtl/>` is laid out as a left-to-right run, so an Arabic string comes out
 * in visual reverse ("رؤى جمال" printed as "جمال رؤى") and any punctuation at a
 * run boundary — the "الجنسية: مصري" colon — lands on the wrong side. The
 * paragraph-level `bidirectional` flag alone does NOT fix it: that sets the
 * paragraph's base direction, while `w:rtl` sets the RUN's.
 *
 * `w:rtl` has a second consequence that has to be handled in the same place:
 * once a run is complex-script, Word reads its size from `w:szCs` and its bold
 * from `w:bCs`, ignoring the Latin `w:sz`/`w:b`. Setting rightToLeft without
 * mirroring those would have silently dropped every Arabic run to Word's
 * default 10pt complex-script size — the 22pt name included.
 *
 * Latin runs are returned untouched: flagging an email address or a phone
 * number RTL would reverse THOSE.
 */
function complexScriptProps(text: string, opts: Partial<IRunOptions>): Partial<IRunOptions> {
  if (!hasArabic(text)) return opts;
  return {
    ...opts,
    rightToLeft: true,
    ...(opts.size !== undefined ? { sizeComplexScript: opts.size } : {}),
    ...(opts.bold !== undefined ? { boldComplexScript: opts.bold } : {}),
  };
}

/**
 * The one TextRun factory. Everything in this file goes through it so a run can
 * never be built without the complex-script treatment above.
 */
function textRun(text: string, opts: Partial<IRunOptions> = {}): TextRun {
  return new TextRun({ text, font: fontFor(text), ...complexScriptProps(text, opts) });
}

/**
 * Build an href for a stored value — users type bare domains
 * ("linkedin.com/in/x"), so prepend https:// when the scheme is missing.
 * Local mirror of render/primitives.toHref (kept here so the DOCX builder
 * stays independent of the React render layer).
 */
function hrefFor(value: string | null | undefined, kind: 'url' | 'email' = 'url'): string {
  const v = (value ?? '').trim();
  if (!v) return '';
  if (kind === 'email') return `mailto:${v}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return v;
  return `https://${v.replace(/^\/+/, '')}`;
}

/**
 * A real Word hyperlink (blue + underline via the built-in 'Hyperlink'
 * character style) — F19: email/LinkedIn/website/item URLs used to export as
 * plain text, losing clickability the PDF already had.
 */
function hyperlink(text: string, url: string, opts: Partial<IRunOptions> = {}): ExternalHyperlink {
  return new ExternalHyperlink({
    link: url,
    children: [textRun(text, { size: SIZES.body, style: 'Hyperlink', ...opts })],
  });
}

/** Helper: build a single TextRun with sensible defaults. */
function run(text: string, opts: Partial<IRunOptions> = {}): TextRun {
  return textRun(text, { size: SIZES.body, color: COLORS.body, ...opts });
}

/** Section heading — same renderer for every section so they're visually identical. */
// RTL flag for the current build. Set once at the top of buildCvDocx and read
// by the paragraph helpers so an Arabic CV renders right-aligned + bidirectional
// (matching the RTL PDF) instead of the Word default LTR/left. Safe as a module
// scalar: the entire paragraph-building phase runs synchronously before the sole
// `await Packer.toBuffer` at the end, so concurrent builds can't interleave it.
let docIsRtl = false;
// AlignmentType.START, not RIGHT (F3): OOXML re-interprets left/right for
// bidirectional paragraphs — `jc=right` on a bidi paragraph resolves to the
// bidi END, i.e. the VISUAL LEFT, so Arabic text rendered left-aligned in
// Word. START resolves to the paragraph's reading-direction start (visual
// right for RTL), which is what an Arabic CV needs.
const rtlParaProps = () =>
  docIsRtl ? { alignment: AlignmentType.START, bidirectional: true } : {};

// Localized GCC enum labels — kept in sync with GCCInfoBlock's PDF maps. Defined
// locally so the .docx builder stays independent of the @react-pdf render layer.
const DOCX_VISA_LABELS: Record<'ar' | 'en', Record<string, string>> = {
  ar: { citizen: 'مواطن', resident: 'مقيم', visit: 'زيارة', 'work-visa': 'تأشيرة عمل', none: '' },
  en: { citizen: 'Citizen', resident: 'Resident', visit: 'Visit', 'work-visa': 'Work Visa', none: '' },
};
const DOCX_MARITAL_LABELS: Record<'ar' | 'en', Record<string, string>> = {
  ar: { single: 'أعزب', married: 'متزوج', none: '' },
  en: { single: 'Single', married: 'Married', none: '' },
};
const DOCX_SAUDIZATION_LABELS: Record<'ar' | 'en', Record<string, string>> = {
  ar: { saudi: 'سعودي', gulf: 'خليجي', expat: 'وافد', none: '' },
  en: { saudi: 'Saudi National', gulf: 'GCC National', expat: 'Expatriate', none: '' },
};
// Kept in sync with the editor's proficiency labels (SectionsForm) — 'none'
// (unrated) intentionally maps to '' so it appends nothing.
const DOCX_SKILL_LEVEL_LABELS: Record<'ar' | 'en', Record<string, string>> = {
  ar: { beginner: 'مبتدئ', intermediate: 'متوسط', advanced: 'متقدم', expert: 'خبير', none: '' },
  en: { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', expert: 'Expert', none: '' },
};

function sectionHeading(label: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 280, after: 120 },
    ...rtlParaProps(),
    children: [
      textRun(label.toUpperCase(), {
        size: SIZES.sectionHeading,
        bold: true,
        color: COLORS.heading,
      }),
    ],
  });
}

/** Body paragraph — generic single-run paragraph. */
function bodyPara(text: string, opts: Partial<IRunOptions> = {}): Paragraph {
  return new Paragraph({
    spacing: { after: 80 },
    ...rtlParaProps(),
    children: [run(text, opts)],
  });
}

/** Helper: title + dates on the same line, dates pinned to the right edge.
 *  `url` (F18) appends a small real hyperlink ("Link"/"رابط") after the title —
 *  the item-level URLs (projects, certifications, publications, courses) were
 *  collected by the editor but never exported. */
function titleDatesPara(
  title: string,
  subtitle: string,
  dates: string,
  url?: string,
): Paragraph[] {
  const paras: Paragraph[] = [];
  const href = hrefFor(url);
  paras.push(
    new Paragraph({
      spacing: { before: 120, after: 20 },
      ...rtlParaProps(),
      // A right tab stop at the content edge so the date pins to the right
      // margin instead of Word's default 720-twip tab grid (F28).
      ...(dates ? { tabStops: [{ type: TabStopType.RIGHT, position: tabRightPos }] } : {}),
      children: [
        run(title, { bold: true, size: SIZES.body }),
        ...(href
          ? [
              run('  ', { size: SIZES.small }),
              hyperlink(docIsRtl ? 'رابط' : 'Link', href, { size: SIZES.small }),
            ]
          : []),
        ...(dates
          ? [textRun(`\t${dates}`, { size: SIZES.small, color: COLORS.muted })]
          : []),
      ],
    }),
  );
  if (subtitle) {
    paras.push(
      new Paragraph({
        spacing: { after: 40 },
        ...rtlParaProps(),
        children: [run(subtitle, { italics: true, size: SIZES.body, color: COLORS.muted })],
      }),
    );
  }
  return paras;
}

/** Bullet item via a proper docx numbering reference. */
function bullet(text: string): Paragraph {
  return new Paragraph({
    numbering: { reference: 'cv-bullets', level: 0 },
    spacing: { after: 40 },
    ...rtlParaProps(),
    children: [run(text)],
  });
}

/** The numbering style used by all bullet lists in the doc. */
const BULLETS_CONFIG = [
  {
    reference: 'cv-bullets',
    levels: [
      {
        level: 0,
        format: LevelFormat.BULLET,
        text: '•',
        alignment: AlignmentType.LEFT,
        style: {
          paragraph: { indent: { left: 360, hanging: 240 } },
        },
      },
    ],
  },
];

/**
 * Default section order for LEGACY documents that carry no block list (older
 * saves + some import paths). A document WITH blocks drives the order from the
 * blocks themselves; this is only the fallback.
 */
const DEFAULT_SECTION_ORDER: BlockType[] = [
  'summary', 'experience', 'education', 'skills', 'languages', 'certifications',
  'projects', 'awards', 'strengths', 'volunteer', 'publications', 'courses',
  'interests', 'social-links', 'references', 'gcc-info',
  // NB: 'portfolio-link' is intentionally NOT here — for legacy (block-less)
  // docs the portfolio URL goes in the contact line, so a portfolio-link
  // section would duplicate it. It renders only when a real portfolio-link
  // block exists (see hasPortfolioLinkBlock below).
];

/** Column reading priority for the linear DOCX: full-width first, then main,
 *  then the side columns. Within a priority, `order` decides. Keeps a
 *  multi-column template from interleaving main + sidebar sections. */
const COLUMN_PRIORITY: Record<string, number> = { full: 0, main: 1, sidebar: 2, extras: 3 };

/**
 * Build the .docx for the given profile + document and return a
 * Buffer ready to be streamed back to the client. `language`
 * controls which side of every BilingualText we pull.
 */
export async function buildCvDocx(
  profile: Profile,
  document: CvDocument,
  language: 'ar' | 'en',
  opts: {
    /** Free-tier footer line (F4) — repeats on every page via the document
     *  footer. The export route decides this from the caller's entitlement
     *  (same server-authoritative rule as the PDF watermark). */
    watermark?: boolean;
  } = {},
): Promise<Buffer> {
  const isAr = language === 'ar';
  docIsRtl = isAr; // drives start-alignment + bidirectional in the paragraph helpers
  // Page size follows the document's own pageSettings (F16) — A4 default,
  // matching the PDF pipeline; the right tab stop derives from the same width.
  const pageSize = document.theme?.page?.size === 'letter' ? PAGE_TWIPS.letter : PAGE_TWIPS.a4;
  tabRightPos = pageSize.width - 2 * PAGE_MARGIN_TWIPS;
  const children: Paragraph[] = [];

  // Heading for a section, honoring the block's per-block controls: a custom
  // title (block.style.customTitle) overrides the default label — requested
  // language first, falling back to the OTHER language (same rule as the PDF's
  // resolveSectionTitle, F6) — and showTitle:false suppresses the heading.
  const headingFor = (block: Block | undefined, defAr: string, defEn: string): Paragraph | null => {
    if (block?.style?.showTitle === false) return null;
    const custom = block?.style?.customTitle;
    const customSide = custom
      ? ((isAr ? custom.ar : custom.en) || '').trim() || ((isAr ? custom.en : custom.ar) || '').trim()
      : '';
    const label = customSide || (isAr ? defAr : defEn);
    // custom-text passes empty defaults — with no custom title there's simply
    // no heading (just the body text), so don't emit an empty heading paragraph.
    if (!label) return null;
    return sectionHeading(label);
  };
  const pushHeading = (block: Block | undefined, defAr: string, defEn: string) => {
    const h = headingFor(block, defAr, defEn);
    if (h) children.push(h);
  };

  // ── Header — name, title, contact (always first, before the ordered body) ──
  const name = pickBilingual(profile.fullName, language) || (isAr ? 'سيرة ذاتية' : 'Curriculum Vitae');
  const jobTitle = pickBilingual(profile.jobTitle, language);
  /**
   * The three header paragraphs are CENTRED, so they cannot use rtlParaProps()
   * (which stamps alignment: START). They still need the paragraph-level
   * `bidirectional` flag on an Arabic document — without it the paragraph's
   * base direction is LTR, which decides where the neutral characters between
   * runs land: the "  •  " separators in the contact line, and any punctuation
   * beside the name. Every other paragraph in the file already sets it.
   */
  const centredParaProps = docIsRtl
    ? { alignment: AlignmentType.CENTER, bidirectional: true }
    : { alignment: AlignmentType.CENTER };
  children.push(
    new Paragraph({
      ...centredParaProps,
      spacing: { after: 60 },
      children: [textRun(name, { size: SIZES.name, bold: true, color: COLORS.heading })],
    }),
  );
  if (jobTitle) {
    children.push(
      new Paragraph({
        ...centredParaProps,
        spacing: { after: 80 },
        children: [textRun(jobTitle, { size: SIZES.jobTitle, color: COLORS.muted })],
      }),
    );
  }

  // Does the document have a dedicated, visible portfolio-link BLOCK? If so the
  // portfolio (and its website fallback) render in that section — so we keep
  // them OUT of the contact line to avoid printing the URL twice (L3). Without
  // such a block, the contact line is the portfolio URL's only home.
  const hasPortfolioLinkBlock = (document.blocks || []).some(
    (b) => b.visible !== false && b.type === 'portfolio-link',
  );

  // Contact line — single row, bullet-separated. The visible text is
  // unchanged (ATS still reads it as plain text), but email/LinkedIn/
  // portfolio/website/github are now REAL hyperlinks (F19) — parity with the
  // PDF's clickable link annotations. Includes portfolio + website + github
  // (F26) — previously dropped from the Word export entirely.
  const contactChildren: ParagraphChild[] = [];
  const pushContact = (text: string, url?: string) => {
    if (contactChildren.length > 0) {
      contactChildren.push(
        new TextRun({ text: '  •  ', font: FONTS.latin, size: SIZES.small, color: COLORS.muted }),
      );
    }
    contactChildren.push(
      url
        ? hyperlink(text, url, { size: SIZES.small })
        : textRun(text, { size: SIZES.small, color: COLORS.muted }),
    );
  };
  if (profile.contact.email) pushContact(profile.contact.email, hrefFor(profile.contact.email, 'email'));
  if (profile.contact.phone) pushContact(profile.contact.phone);
  const location = pickBilingual(profile.contact.location, language);
  if (location) pushContact(location);
  if (profile.contact.linkedin) pushContact(profile.contact.linkedin, hrefFor(profile.contact.linkedin));
  if (!hasPortfolioLinkBlock && profile.contact.portfolio) pushContact(profile.contact.portfolio, hrefFor(profile.contact.portfolio));
  if (!hasPortfolioLinkBlock && profile.contact.website) pushContact(profile.contact.website, hrefFor(profile.contact.website));
  if (profile.contact.github) pushContact(profile.contact.github, hrefFor(profile.contact.github));
  if (contactChildren.length > 0) {
    children.push(
      new Paragraph({
        ...centredParaProps,
        spacing: { after: 200 },
        children: contactChildren,
      }),
    );
  }

  // ── Per-type section renderers ──────────────────────────────────────────
  // Each takes the originating block (for custom title / showTitle) and
  // appends its paragraphs to `children`. Data-presence guards stay so an
  // empty section never emits a bare heading.
  const renderers: Partial<Record<BlockType, (block?: Block) => void>> = {
    summary: (block) => {
      const summary = pickBilingual(profile.summary, language);
      if (!summary) return;
      pushHeading(block, 'الملخص المهني', 'Professional Summary');
      children.push(bodyPara(summary));
    },
    experience: (block) => {
      if (profile.experiences.length === 0) return;
      pushHeading(block, 'الخبرة العملية', 'Work Experience');
      for (const exp of profile.experiences) {
        const expTitle = pickBilingual(exp.jobTitle, language);
        const company = pickBilingual(exp.company, language);
        const dates = exp.startDate
          ? formatDateRange(exp.startDate, exp.endDate || '', Boolean(exp.isCurrent), language)
          : '';
        children.push(...titleDatesPara(expTitle, company, dates));
        for (const r of exp.responsibilities || []) {
          const rt = pickBilingual(r, language);
          if (rt) children.push(bullet(rt));
        }
      }
    },
    education: (block) => {
      if (profile.education.length === 0) return;
      pushHeading(block, 'التعليم', 'Education');
      for (const ed of profile.education) {
        const degree = pickBilingual(ed.degree, language);
        const institution = pickBilingual(ed.institution, language);
        const dates = ed.startDate
          ? formatDateRange(ed.startDate, ed.endDate || '', false, language)
          : '';
        children.push(...titleDatesPara(degree, institution, dates));
        const field = pickBilingual(ed.fieldOfStudy, language);
        const gpa = ed.gpa?.trim();
        const meta = [field, gpa ? (isAr ? `المعدل: ${gpa}` : `GPA: ${gpa}`) : '']
          .filter(Boolean)
          .join('  •  ');
        if (meta) children.push(bodyPara(meta, { color: COLORS.muted, size: SIZES.small }));
        const desc = pickBilingual(ed.description, language);
        if (desc) children.push(bodyPara(desc, { color: COLORS.muted }));
      }
    },
    skills: (block) => {
      if (profile.skills.length === 0) return;
      pushHeading(block, 'المهارات', 'Skills');
      // Append the proficiency word when rated (F20) — the PDF shows level
      // dots; the Word export used to join bare names and drop the ratings.
      children.push(
        bodyPara(
          profile.skills
            .map((s) => {
              const n = pickBilingual(s.name, language);
              const lvl = DOCX_SKILL_LEVEL_LABELS[language][s.level] || '';
              return lvl ? `${n} (${lvl})` : n;
            })
            .join('  •  '),
        ),
      );
    },
    languages: (block) => {
      if (profile.languages.length === 0) return;
      pushHeading(block, 'اللغات', 'Languages');
      children.push(
        bodyPara(
          profile.languages
            .map((l) => {
              const n = pickBilingual(l.name, language);
              const p = pickBilingual(l.proficiency, language);
              return p ? `${n} — ${p}` : n;
            })
            .join('  •  '),
        ),
      );
    },
    certifications: (block) => {
      if (profile.certifications.length === 0) return;
      pushHeading(block, 'الشهادات', 'Certifications');
      for (const c of profile.certifications) {
        children.push(
          ...titleDatesPara(
            pickBilingual(c.name, language),
            pickBilingual(c.issuer, language),
            c.date ? formatMonthYear(c.date, language) : '',
            c.url,
          ),
        );
      }
    },
    projects: (block) => {
      if (profile.projects.length === 0) return;
      pushHeading(block, 'المشاريع', 'Projects');
      for (const p of profile.projects) {
        const tech = (p.technologies || []).join(', ');
        children.push(
          ...titleDatesPara(
            pickBilingual(p.name, language),
            tech,
            p.date ? formatMonthYear(p.date, language) : '',
            p.url,
          ),
        );
        const desc = pickBilingual(p.description, language);
        if (desc) children.push(bodyPara(desc));
      }
    },
    awards: (block) => {
      if (profile.awards.length === 0) return;
      pushHeading(block, 'الجوائز والتكريمات', 'Awards & Honors');
      for (const a of profile.awards) {
        children.push(
          ...titleDatesPara(
            pickBilingual(a.name, language),
            pickBilingual(a.issuer, language),
            a.date ? formatMonthYear(a.date, language) : '',
          ),
        );
        const desc = pickBilingual(a.description, language);
        if (desc) children.push(bodyPara(desc, { color: COLORS.muted }));
      }
    },
    strengths: (block) => {
      if (profile.strengths.length === 0) return;
      pushHeading(block, 'نقاط القوة', 'Key Strengths');
      for (const s of profile.strengths) {
        const title = pickBilingual(s.title, language);
        children.push(bodyPara(s.metric ? `${title} — ${s.metric}` : title, { bold: true }));
        const desc = pickBilingual(s.description, language);
        if (desc) children.push(bodyPara(desc, { color: COLORS.muted }));
      }
    },
    volunteer: (block) => {
      if (profile.volunteer.length === 0) return;
      pushHeading(block, 'العمل التطوعي', 'Volunteer Experience');
      for (const v of profile.volunteer) {
        const dates = v.startDate ? formatDateRange(v.startDate, v.endDate || '', false, language) : '';
        children.push(...titleDatesPara(pickBilingual(v.role, language), pickBilingual(v.organization, language), dates));
        const desc = pickBilingual(v.description, language);
        if (desc) children.push(bodyPara(desc));
      }
    },
    publications: (block) => {
      if (profile.publications.length === 0) return;
      pushHeading(block, 'المنشورات', 'Publications');
      for (const p of profile.publications) {
        // formatMonthYear, not the raw "2024-01" string — same localization the
        // PDF's PublicationsBlock applies (F12 parity).
        children.push(
          ...titleDatesPara(
            pickBilingual(p.title, language),
            pickBilingual(p.venue, language),
            p.date ? formatMonthYear(p.date, language) : '',
            p.url,
          ),
        );
        if (p.coAuthors) {
          children.push(bodyPara((isAr ? 'المشاركون: ' : 'Co-authors: ') + p.coAuthors, { color: COLORS.muted, size: SIZES.small }));
        }
      }
    },
    courses: (block) => {
      if (profile.courses.length === 0) return;
      pushHeading(block, 'الدورات التدريبية', 'Courses');
      for (const c of profile.courses) {
        children.push(
          ...titleDatesPara(
            pickBilingual(c.name, language),
            pickBilingual(c.provider, language),
            c.date ? formatMonthYear(c.date, language) : '',
            c.url,
          ),
        );
      }
    },
    interests: (block) => {
      const joined = profile.interests.map((i) => pickBilingual(i, language)).filter(Boolean).join('  •  ');
      if (!joined) return;
      pushHeading(block, 'الاهتمامات', 'Interests');
      children.push(bodyPara(joined));
    },
    'social-links': (block) => {
      // Prefer the prettier handle for DISPLAY (matches the PDF's
      // SocialLinksBlock — F12 parity); the url still backs a real hyperlink.
      const rows = profile.socialLinks
        .map((sl) => {
          const label = pickBilingual(sl.label, language);
          const display = sl.handle || sl.url;
          return display ? { label, display, url: sl.url } : null;
        })
        .filter((r): r is { label: string; display: string; url: string } => r !== null);
      if (rows.length === 0) return;
      pushHeading(block, 'روابط', 'Links');
      for (const r of rows) {
        const href = hrefFor(r.url);
        children.push(
          new Paragraph({
            spacing: { after: 80 },
            ...rtlParaProps(),
            children: [
              run(`${r.label}: `, { size: SIZES.small }),
              href
                ? hyperlink(r.display, href, { size: SIZES.small })
                : run(r.display, { size: SIZES.small, color: COLORS.muted }),
            ],
          }),
        );
      }
    },
    'portfolio-link': (block) => {
      // The portfolio URL as a labeled, ATS-readable line (F26 — this block was
      // silently dropped from the Word export before). Real hyperlink (F19).
      const url = profile.contact.portfolio || profile.contact.website;
      if (!url) return;
      pushHeading(block, 'البورتفوليو', 'Portfolio');
      children.push(
        new Paragraph({
          spacing: { after: 80 },
          ...rtlParaProps(),
          children: [hyperlink(url, hrefFor(url), { size: SIZES.small })],
        }),
      );
    },
    'custom-text': (block) => {
      // Free-form block — content lives on the block, not the Profile (F26).
      const text = block?.customContent ? pickBilingual(block.customContent, language) : '';
      if (!text) return;
      pushHeading(block, '', ''); // custom-text has no default label; heading only if a customTitle is set
      children.push(bodyPara(text));
    },
    references: (block) => {
      if (profile.references.length === 0) return;
      pushHeading(block, 'المراجع', 'References');
      for (const r of profile.references) {
        const subtitle = [pickBilingual(r.title, language), pickBilingual(r.company, language)]
          .filter(Boolean)
          .join(' — ');
        children.push(...titleDatesPara(pickBilingual(r.name, language), subtitle, ''));
        const contactBits = [r.email, r.phone].filter(Boolean);
        if (contactBits.length) {
          children.push(bodyPara(contactBits.join('  •  '), { color: COLORS.muted, size: SIZES.small }));
        }
      }
    },
    'gcc-info': (block) => {
      // Gulf-specific fields. Now includes the Hijri DOB + Saudization category
      // (F24) — the product's core Gulf differentiator that was missing in Word.
      const hasGccFields =
        pickBilingual(profile.gcc.nationality, language) ||
        profile.gcc.visaStatus !== 'none' ||
        profile.gcc.gregorianDateOfBirth ||
        profile.gcc.hijriDateOfBirth ||
        profile.gcc.maritalStatus !== 'none' ||
        profile.gcc.saudizationCategory !== 'none';
      if (!hasGccFields) return;
      pushHeading(block, 'البيانات الشخصية', 'Personal Information');
      const nat = pickBilingual(profile.gcc.nationality, language);
      if (nat) children.push(bodyPara((isAr ? 'الجنسية: ' : 'Nationality: ') + nat));
      if (profile.gcc.saudizationCategory !== 'none') {
        const sat = DOCX_SAUDIZATION_LABELS[language][profile.gcc.saudizationCategory] || '';
        if (sat) children.push(bodyPara((isAr ? 'التصنيف: ' : 'Category: ') + sat));
      }
      if (profile.gcc.visaStatus !== 'none') {
        const visaLabel = DOCX_VISA_LABELS[language][profile.gcc.visaStatus] || '';
        if (visaLabel) children.push(bodyPara((isAr ? 'حالة الإقامة: ' : 'Visa Status: ') + visaLabel));
      }
      if (profile.gcc.gregorianDateOfBirth) {
        children.push(bodyPara((isAr ? 'تاريخ الميلاد: ' : 'Date of Birth: ') + profile.gcc.gregorianDateOfBirth));
      }
      if (profile.gcc.hijriDateOfBirth) {
        children.push(bodyPara((isAr ? 'تاريخ الميلاد (هجري): ' : 'Date of Birth (Hijri): ') + profile.gcc.hijriDateOfBirth));
      }
      if (profile.gcc.maritalStatus !== 'none') {
        const maritalLabel = DOCX_MARITAL_LABELS[language][profile.gcc.maritalStatus] || '';
        if (maritalLabel) children.push(bodyPara((isAr ? 'الحالة الاجتماعية: ' : 'Marital Status: ') + maritalLabel));
      }
    },
  };

  // ── Ordered dispatch ────────────────────────────────────────────────────
  // Drive the section order from the document's visible blocks (sorted by
  // `order`), honoring reordering + custom titles. `header` is already drawn
  // above; spacer/divider/qr-code carry no ATS-useful text so they're skipped.
  // A repeated block type renders once (its data comes from the shared Profile).
  const blocks = document.blocks || [];
  const orderedEntries: Array<{ type: BlockType; block?: Block }> =
    blocks.length > 0
      ? [...blocks]
          .filter((b) => b.visible !== false && b.type !== 'header')
          // Read in COLUMN order (full → main → sidebar → extras), then `order`
          // within a column. Sorting by global `order` alone interleaved a
          // multi-column template's main + sidebar sections into a jumbled
          // reading sequence in the linear Word doc (L4).
          .sort(
            (a, b) =>
              (COLUMN_PRIORITY[a.column ?? 'main'] ?? 1) - (COLUMN_PRIORITY[b.column ?? 'main'] ?? 1) ||
              a.order - b.order,
          )
          .map((b) => ({ type: b.type, block: b }))
      : DEFAULT_SECTION_ORDER.map((type) => ({ type }));

  const rendered = new Set<BlockType>();
  for (const { type, block } of orderedEntries) {
    const renderer = renderers[type];
    if (!renderer) continue; // spacer / divider / qr-code / header — no-op
    // custom-text is repeatable (each carries its own content); everything else
    // pulls from the shared Profile, so render it at most once.
    if (type !== 'custom-text') {
      if (rendered.has(type)) continue;
      rendered.add(type);
    }
    renderer(block);
  }

  // Free-tier footer line (F4) — lives in the document footer so Word repeats
  // it on EVERY page, mirroring the PDF's per-page watermark. Small + gray so
  // it never competes with content; removed entirely for clean exports.
  const wmText = isAr
    ? 'أُنشئت مجاناً على cveeez.net — رقِّ لإزالة هذا السطر'
    : 'Created free on cveeez.net — upgrade to remove this line';
  const footers = opts.watermark
    ? {
        default: new Footer({
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [
                textRun(wmText, { size: 14 /* 7pt */, color: '9CA3AF' }),
              ],
            }),
          ],
        }),
      }
    : undefined;

  // Build the actual docx.
  const docxDoc = new DocxDocument({
    creator: 'cveeez',
    title: name,
    description: jobTitle || 'CV',
    numbering: { config: BULLETS_CONFIG },
    styles: {
      paragraphStyles: [
        {
          id: 'Normal',
          name: 'Normal',
          // sizeComplexScript mirrors size for the same reason every Arabic run
          // sets it explicitly: an RTL run takes its size from w:szCs, so a
          // style that only sets w:sz leaves Arabic at Word's 10pt default.
          run: {
            size: SIZES.body,
            sizeComplexScript: SIZES.body,
            color: COLORS.body,
            font: FONTS.latin,
          },
          paragraph: { spacing: { line: 280, after: 80 } },
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            // Sheet size from the doc's own pageSettings (F16) — A4 default,
            // Letter when chosen — instead of Word's implicit Letter.
            size: { width: pageSize.width, height: pageSize.height },
            // ATS-friendly margins per the 2026 Jobscan guidance (0.75in).
            margin: {
              top: PAGE_MARGIN_TWIPS,
              right: PAGE_MARGIN_TWIPS,
              bottom: PAGE_MARGIN_TWIPS,
              left: PAGE_MARGIN_TWIPS,
            },
          },
        },
        ...(footers ? { footers } : {}),
        children,
      },
    ],
  });

  // Packer.toBuffer returns a Node Buffer — the API route streams it
  // straight back as a binary response with the .docx Content-Type.
  return Packer.toBuffer(docxDoc);
}
