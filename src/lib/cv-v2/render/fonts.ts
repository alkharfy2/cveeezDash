/**
 * CV fonts.
 *
 * The CV is now rendered as real DOM (preview) and printed to PDF by headless
 * Chromium — no more @react-pdf font registration. Both paths load the SAME
 * TTFs from /public/fonts/cv-v2 via @font-face. The family names below MUST
 * match the `pdf` strings in tokens/typography.ts (the blocks set
 * `fontFamily: fonts.heading.pdf`, e.g. 'Cairo').
 *
 * registerPdfFonts() is kept as a no-op so existing callers
 * (CvDocument, CoverLetterDocument) don't need to change.
 */

const FONT_DIR = '/fonts/cv-v2';

/** Kept for back-compat. Fonts now load via CSS @font-face, not react-pdf. */
export function registerPdfFonts() {
  /* no-op — see cvFontFaceCss() */
}

interface FaceDef {
  family: string;
  /** weight → ttf filename (sans dir) */
  weights: Record<number, string>;
}

// 600 maps to the 700 cut for families that don't ship a semibold (Tajawal,
// Amiri, Lato) — same fallback the old react-pdf registration used.
const FACES: FaceDef[] = [
  { family: 'Cairo',   weights: { 400: 'Cairo-400.ttf',   600: 'Cairo-600.ttf',   700: 'Cairo-700.ttf' } },
  { family: 'Tajawal', weights: { 400: 'Tajawal-400.ttf', 600: 'Tajawal-700.ttf', 700: 'Tajawal-700.ttf' } },
  { family: 'Amiri',   weights: { 400: 'Amiri-400.ttf',   600: 'Amiri-700.ttf',   700: 'Amiri-700.ttf' } },
  { family: 'Poppins', weights: { 400: 'Poppins-400.ttf', 600: 'Poppins-600.ttf', 700: 'Poppins-700.ttf' } },
  { family: 'Lato',    weights: { 400: 'Lato-400.ttf',    600: 'Lato-700.ttf',    700: 'Lato-700.ttf' } },
  // Real monospace for the tech-mono preset (F8) — previously the preset's PDF
  // stack silently fell back to Lato because no mono TTF was shipped, so
  // "tech-mono" printed proportional. Serverless Chromium has no system fonts,
  // hence a shipped TTF (not a CSS fallback stack) is the only reliable mono.
  { family: 'JetBrains Mono', weights: { 400: 'JetBrainsMono-400.ttf', 600: 'JetBrainsMono-700.ttf', 700: 'JetBrainsMono-700.ttf' } },
];

/**
 * @font-face CSS for every CV font family/weight.
 *
 * @param origin Absolute origin (e.g. "http://localhost:9004") to prefix font
 *   URLs with. Pass it for the server PDF path (Chromium needs absolute URLs);
 *   omit for the in-app preview where same-origin relative URLs resolve fine.
 */
export function cvFontFaceCss(origin = ''): string {
  const base = `${origin}${FONT_DIR}`;
  const rules: string[] = [];
  for (const { family, weights } of FACES) {
    for (const [weight, file] of Object.entries(weights)) {
      rules.push(
        `@font-face{font-family:'${family}';font-style:normal;` +
          `font-weight:${weight};font-display:swap;` +
          `src:url('${base}/${file}') format('truetype');}`,
      );
    }
  }
  return rules.join('\n');
}
