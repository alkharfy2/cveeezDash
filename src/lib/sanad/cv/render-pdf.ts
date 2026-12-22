import { buildCvHtml } from '../../cv-v2/render/build-cv-html';
import { groupSkills, SKILL_GROUP_LABELS, type SkillGroupKind } from './skill-groups';
import { launchCvBrowser } from '../../cv-v2/render/launch-browser';
import { resolvePageSettings } from '../../cv-v2/tokens';
import type { Document, Profile } from '../../cv-v2/schema';
import type { RenderCvPdfResult } from '../../cv-v2/render/render-cv-pdf';

type Options = { profile: Profile; document: Document; language: 'ar' | 'en' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[char]!);

/** Sanad-only shell hook. cv-v2 is checksum-locked and its print wrapper has no
 * CSS/title option. Keep its HTML, embedded fonts, shaping and browser slot cap.
 * Feature settings are non-additive: retain the shell's ligature policy (including
 * Amiri's rlig exception), adding only kern=0. Never disable init/medi/fina.
 */
/** Arabic harakat (tanween, short vowels, shadda, sukun). Production Chromium 156 draws them as separate runs, and
 * pdftotext then splits the word around them («مؤسسًا» → «مؤسًس ا», «جنيهًا» → «جنيًه ا»), measured 2026-11-30 even with
 * kerning off. ATS parsers read that text layer, so Sanad prints Arabic without harakat. Meaning is unchanged, and
 * both gate engines already fold harakat (normalizeVerbatim), so verbatim checks are unaffected. */
export const stripHarakat = (text: string): string => text.replace(/[ً-ْ]/gu, '');

/** Isolate each skill item in its own bidi span and anchor the skills paragraph's
 * base direction to the CV language. cv-v2's Text primitive uses unicode-bidi:plaintext,
 * so a Latin-initial skill in an Arabic CV gave the whole paragraph an LTR base direction
 * and caused wrapped Arabic items to split around the Latin run in the PDF text layer.
 * Keeping opposite-script items in inline-block prevents a long Latin (or Arabic) skill
 * from wrapping across lines shared with the other script. */
function isolateSkillItems(html: string, opts: Options): string {
  const block = opts.document.blocks.find(b => b.id === 'master-skills');
  if (!block?.customContent) return html;
  const lang = opts.language;
  const sep = block.customContent[lang] ? (lang === 'ar' ? '، ' : ', ') : (block.customContent.ar ? '، ' : ', ');
  const raw = opts.profile.skills.map(s => s.name[lang] || s.name.ar || s.name.en).filter(Boolean);
  const items = raw.map(stripHarakat);
  if (!items.length) return html;
  const blockStart = html.indexOf('<div data-block-id="master-skills"');
  if (blockStart < 0) return html;
  const nextBlock = html.indexOf('<div data-block-id="', blockStart + 1);
  const blockEnd = nextBlock >= 0 ? nextBlock : html.length;
  // Owner 4-أ: the same grouping selection-to-cv printed (one labelled line per group), else one plain line.
  const groups = groupSkills(raw.map((text, i) => ({ id: String(i), text })));
  const labelOf = (kind: SkillGroupKind) => SKILL_GROUP_LABELS[kind][lang === 'ar' ? 'ar' : 'en'];
  const lines = groups.length > 1 ? groups.map(g => ({ label: labelOf(g.kind), items: g.ids.map(i => items[Number(i)]) }))
    : [{ label: '', items }];
  const rawNeedle = `>${escapeHtml(lines.map(l => (l.label ? `${l.label} ` : '') + l.items.join(sep)).join('\n'))}</span>`;
  const pos = html.indexOf(rawNeedle, blockStart);
  if (pos < 0 || pos >= blockEnd) return html;
  const isOppositeScript = lang === 'ar'
    ? (s: string) => !/\p{Script=Arabic}/u.test(s) && /\p{Script=Latin}/u.test(s)
    : (s: string) => /\p{Script=Arabic}/u.test(s) && !/\p{Script=Latin}/u.test(s);
  const bdi = (item: string) => isOppositeScript(item)
    ? `<bdi class="sanad-skill-isolate">${escapeHtml(item)}</bdi>` : `<bdi>${escapeHtml(item)}</bdi>`;
  const isolated = lines.map(l => (l.label ? `<span class="sanad-skill-label">${escapeHtml(l.label)}</span> ` : '')
    + l.items.map(bdi).join(sep)).join('\n');
  return `${html.slice(0, pos)}>${isolated}</span>${html.slice(pos + rawNeedle.length)}`;
}

export async function buildSanadCvHtml(opts: Options): Promise<string> {
  // Harakat occur only in text nodes; the embedded fonts are base64 and the CSS is ASCII.
  const stripped = stripHarakat(await buildCvHtml({ ...opts, atsMode: true, watermark: false, origin: 'http://127.0.0.1' }));
  const html = isolateSkillItems(stripped, opts);
  const name = stripHarakat(opts.profile.fullName[opts.language] || opts.profile.fullName.ar || opts.profile.fullName.en);
  const skillsDir = opts.language === 'ar' ? 'rtl' : 'ltr';
  return html.replace('</head>', `<title>${escapeHtml(name)}</title>
<style>
[data-cv-page], [data-cv-page] * {
  font-kerning: none !important;
  font-feature-settings: "liga" 0, "clig" 0, "dlig" 0, "rlig" 0, "kern" 0 !important;
  letter-spacing: 0 !important;
}
[data-cv-page] [style*="Amiri"], [data-cv-page] [style*="Amiri"] * {
  font-feature-settings: "liga" 0, "clig" 0, "dlig" 0, "kern" 0 !important;
}
/* Cairo's tall title glyphs can extend above a fragmented flex item's line
 * box. Chromium 156 then paints a sliver of the NEXT item's first glyph on
 * the preceding sheet (twin 12: baseline 816.75, clip bottom 805.887 pt).
 * Contain title ink within its box before Chromium applies page clips. The
 * measured overhang is 0.089 pt; 2 pt of top room alone covers it (and the
 * taller madda variant in the render suite) without loosening every title's
 * line box, which would push long CVs onto another page. */
[data-cv-page] span[style*="font-weight:700"][style*="line-height:1.25"] {
  padding-top: 2pt;
}
[data-block-id="master-skills"] span { overflow: visible !important; }
[data-block-id="master-skills"] > div > span:last-child {
  direction: ${skillsDir} !important;
  unicode-bidi: isolate !important;
}
[data-block-id="master-skills"] bdi { unicode-bidi: isolate; }
[data-block-id="master-skills"] .sanad-skill-label { font-weight: 700; }
[data-block-id="master-skills"] .sanad-skill-isolate {
  display: inline-block;
  max-width: 100%;
}
</style></head>`);
}

const countPages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page[^sR]/g) ?? []).length;

/** Mirrors cv-v2's print/fit policy, with the Sanad shell applied on BOTH passes.
 * Reuse the shared launcher: its concurrency cap, timeout and close handling apply.
 */
export async function renderSanadCvPdf(opts: Options): Promise<RenderCvPdfResult> {
  const settings = resolvePageSettings(opts.document.theme);
  const browser = await launchCvBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Math.round(settings.widthMm * 96 / 25.4), height: Math.round(settings.heightMm * 96 / 25.4) });
    const print = async (document: Document) => {
      await page.setContent(await buildSanadCvHtml({ ...opts, document }), { waitUntil: 'load', timeout: 30_000 });
      await page.evaluate('document.fonts.ready.then(() => true)');
      return Buffer.from(await page.pdf({ format: settings.sizeKey === 'letter' ? 'Letter' : 'A4',
        printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false,
        margin: { top: '0', bottom: '0', left: '0', right: '0' } }));
    };
    let pdf = await print(opts.document), pages = countPages(pdf), squeezed = false;
    if (pages > 1 && opts.document.theme.density !== 'compact') {
      const tight = await print({ ...opts.document, theme: { ...opts.document.theme, density: 'compact' } });
      const tightPages = countPages(tight);
      if (tightPages < pages) { pdf = tight; pages = tightPages; squeezed = true; }
    }
    return { pdf, pages, squeezed };
  } finally { await browser.close().catch(() => {}); }
}
