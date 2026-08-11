/**
 * Server-side @font-face CSS with the TTFs INLINED as data: URIs.
 * DASHBOARD-OWNED — not mirrored from the site.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 *
 * The upstream `cvFontFaceCss(origin)` emits `src: url('https://host/fonts/…')`
 * and relies on Chromium fetching each TTF over HTTP. That is measurably broken
 * in the way this renderer is actually driven, and broken SILENTLY:
 *
 *   1. CORS. We hand Chromium the markup with `page.setContent()`, which leaves
 *      the document on an OPAQUE origin (about:blank). CSS @font-face is
 *      CORS-restricted by spec, so every font fetch is cross-origin and needs
 *      `Access-Control-Allow-Origin` — which Next does NOT send for /public.
 *      Verified by controlled experiment (scripts/cv-gate.ts, GATE_NO_CORS=1):
 *      the server returns HTTP 200 with the full font body and Chromium still
 *      reports the face as `error`, then silently falls back. On a developer's
 *      machine the fallback is a system Arabic font and the output looks fine.
 *      On Vercel there are NO system fonts, so the same fallback is tofu.
 *
 *   2. Self-fetch. It makes a serverless function issue HTTP requests to its own
 *      public origin. On any deployment with Vercel Deployment Protection (all
 *      preview deployments by default) those requests get a 401 HTML page
 *      instead of a font — again silently, again tofu.
 *
 *   3. Latency. Four sequential round trips on a cold start, for bytes that are
 *      sitting on the same filesystem.
 *
 * Inlining removes all three at once: the render becomes hermetic. Nothing is
 * fetched, so nothing can be blocked, unauthorised, slow, or misconfigured.
 *
 * ── Deployment requirement ─────────────────────────────────────────────────
 *
 * Next does NOT bundle `public/` into serverless functions (the CDN serves it),
 * so reading these files at runtime requires an explicit trace hint. See
 * `outputFileTracingIncludes` in next.config.ts. Without it this throws on
 * Vercel and renders fine locally — which is the worst possible failure shape,
 * hence the loud error rather than a quiet fallback.
 */

import fs from 'fs';
import path from 'path';

const FONT_DIR_REL = path.join('public', 'fonts', 'cv-v2');

/**
 * family → weight → filename.
 *
 * MUST stay in sync with FACES in ./fonts.ts (the client-preview copy) and with
 * the `pdf` strings in tokens/typography.ts, which is what the blocks actually
 * set as `fontFamily`. A family named here but absent from typography is dead
 * weight; a family in typography but absent here renders as tofu.
 *
 * 600 maps to the 700 cut for families that ship no semibold — same fallback
 * the client copy uses, so preview and print pick identical files.
 */
const FACES: { family: string; weights: Record<number, string> }[] = [
  { family: 'Cairo', weights: { 400: 'Cairo-400.ttf', 600: 'Cairo-600.ttf', 700: 'Cairo-700.ttf' } },
  { family: 'Tajawal', weights: { 400: 'Tajawal-400.ttf', 600: 'Tajawal-700.ttf', 700: 'Tajawal-700.ttf' } },
  { family: 'Amiri', weights: { 400: 'Amiri-400.ttf', 600: 'Amiri-700.ttf', 700: 'Amiri-700.ttf' } },
  { family: 'Poppins', weights: { 400: 'Poppins-400.ttf', 600: 'Poppins-600.ttf', 700: 'Poppins-700.ttf' } },
  { family: 'Lato', weights: { 400: 'Lato-400.ttf', 600: 'Lato-700.ttf', 700: 'Lato-700.ttf' } },
  { family: 'JetBrains Mono', weights: { 400: 'JetBrainsMono-400.ttf', 600: 'JetBrainsMono-700.ttf', 700: 'JetBrainsMono-700.ttf' } },
];

/**
 * Per-file base64 cache, keyed by filename.
 *
 * A warm serverless container renders many CVs; re-reading and re-encoding
 * ~3.7MB of TTFs each time would be pure waste. Module scope survives across
 * invocations on the same container.
 */
const base64Cache = new Map<string, string>();

function fontDir(): string {
  return path.join(process.cwd(), FONT_DIR_REL);
}

function readFontBase64(file: string): string {
  const cached = base64Cache.get(file);
  if (cached) return cached;

  const full = path.join(fontDir(), file);
  let buf: Buffer;
  try {
    buf = fs.readFileSync(full);
  } catch (e) {
    throw new Error(
      `CV font missing at ${full}. Serverless Chromium has no system fonts, so ` +
        `rendering without it would silently produce unreadable output rather than ` +
        `fail. Ensure next.config.ts outputFileTracingIncludes ships ` +
        `public/fonts/cv-v2/** with the render route. (${e instanceof Error ? e.message : e})`,
    );
  }
  const b64 = buf.toString('base64');
  base64Cache.set(file, b64);
  return b64;
}

/**
 * Which families does this markup actually use?
 *
 * The render blocks set `fontFamily` in INLINE styles, so a family in use
 * appears literally in the markup. Inlining only those keeps a typical document
 * around 2MB of CSS instead of 5MB — worth it since this string is parsed by
 * Chromium on every render.
 *
 * Returns ALL families when detection finds none. That is deliberate: a missed
 * detection must degrade to "slightly heavier" and never to "wrong font".
 */
function familiesUsedIn(markup: string): string[] {
  const used = FACES.filter((f) => markup.includes(f.family)).map((f) => f.family);
  return used.length ? used : FACES.map((f) => f.family);
}

/**
 * @font-face rules with every TTF embedded as a data: URI.
 *
 * @param markup Rendered CV body markup, used to pick the families to embed.
 *   Omit to embed everything.
 */
export function cvFontFaceCssInline(markup?: string): string {
  const wanted = markup ? familiesUsedIn(markup) : FACES.map((f) => f.family);
  const rules: string[] = [];

  for (const { family, weights } of FACES) {
    if (!wanted.includes(family)) continue;
    for (const [weight, file] of Object.entries(weights)) {
      rules.push(
        `@font-face{font-family:'${family}';font-style:normal;` +
          `font-weight:${weight};` +
          // `font-display:block`, not `swap`. There is no user watching a
          // progressive paint here — there is a screenshot about to be taken.
          // `swap` would authorise Chromium to paint a fallback face first, and
          // for a data: URI there is nothing to wait for anyway.
          `font-display:block;` +
          `src:url('data:font/ttf;base64,${readFontBase64(file)}') format('truetype');}`,
      );
    }
  }
  return rules.join('\n');
}
