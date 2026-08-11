/**
 * PHASE 0 GATE — the go/no-go check for the whole CV port. THROWAWAY.
 *
 *   npx tsx scripts/cv-gate.mts
 *
 * Renders the hostile Arabic fixture through the vendored engine and answers
 * three questions with artefacts rather than opinions:
 *
 *   1. VISUAL — writes a PNG so a human (or an agent that can read images) can
 *      LOOK at the Arabic and confirm the letters are joined and the numbers,
 *      percent signs and Latin brand names sit at the right end of the line.
 *      No amount of passing code proves this; only looking does.
 *
 *   2. TEXT LAYER — inspects the produced PDF's object structure. A CV whose
 *      "text" is a picture is worthless to an ATS, and that is precisely what
 *      the dashboard's existing jspdf + html2canvas path produces. Arabic in a
 *      real text layer requires CID (/Type0) fonts, so their presence — and the
 *      absence of a page-sized image — is the discriminator.
 *
 *   3. FIDELITY — reports page count and byte size, so a silently blank or
 *      absurdly heavy render is visible immediately.
 *
 * Deliberately standalone: no dev server, no auth, no Firestore. If this fails,
 * it fails for a reason inside the engine, not inside the app around it.
 *
 * ⚠️ KNOWN BLIND SPOT — read before trusting a green run.
 *
 * This script runs under tsx, so there is exactly ONE React in the process
 * (18.3.1 from node_modules) on both the element-creating and the rendering
 * side. A built Next server is NOT like that: Next vendors its own React (19
 * canary) into the app graph, so the two sides can disagree and every element
 * gets rejected — see the note in render/build-cv-html.ts. That bug passed this
 * gate cleanly and only appeared on the first production render.
 *
 * So this gate proves the ENGINE (Arabic shaping, fonts, PDF text layer). It
 * does not prove the INTEGRATION. For that, build and hit the real route:
 *   npx next build && npx next start -p 9055
 * then call POST /api/cv/render with a staff token, or open /dashboard/cv-lab.
 */

// NOTE: .ts, not .mts, deliberately. The dashboard's package.json declares no
// "type": "module", so tsx compiles the vendored engine as CommonJS. An .mts
// entry point is ESM, and ESM importing CJS cannot statically see named
// exports — every `import { DocumentSchema }` fails with "does not provide an
// export named" even though the export is right there. Staying in CJS keeps
// the whole graph in one module system.
import fs from 'fs';
import path from 'path';
import { createServer } from 'http';

import { buildCvHtml } from '../src/lib/cv-v2/render/build-cv-html';
import { launchCvBrowser } from '../src/lib/cv-v2/render/launch-browser';
import { SAMPLE_PROFILE } from '../src/lib/cv-v2/fixtures/sample-profile';
import { PRESETS } from '../src/lib/cv-v2/presets';
// Imported from the concrete modules, not the `schema/` barrel: tsx's ESM
// transform does not re-export through a chain of `export *` the way the Next
// bundler does. A script-runner quirk only — the app imports the barrel and
// typechecks clean.
import { DocumentSchema } from '../src/lib/cv-v2/schema/document';
import type { Profile } from '../src/lib/cv-v2/schema/profile';

const OUT_DIR = path.join(__dirname, '..', '.cv-gate-out');

/** See the same list in the lab page — one line, five ways to get bidi wrong. */
const HOSTILE_BULLETS = [
  {
    ar: 'خفّضت زمن الاستجابة من 850ms إلى 120ms (بنسبة 86%) على منصة Amazon Web Services.',
    en: 'Cut p95 latency from 850ms to 120ms (86%) on Amazon Web Services.',
  },
  {
    ar: 'أدرت ميزانية قدرها 1,250,000 ج.م وفريقاً من ٧ مهندسين عبر 3 دول.',
    en: 'Managed a EGP 1,250,000 budget and a team of 7 engineers across 3 countries.',
  },
  {
    ar: 'نفّذت CI/CD باستخدام GitHub Actions وقلّلت زمن النشر ٤٥٪.',
    en: 'Implemented CI/CD with GitHub Actions, cutting deploy time by 45%.',
  },
];

/**
 * Serve /public over HTTP for the duration of the run.
 *
 * The fonts MUST come over http:// with an absolute origin. Chromium in a
 * print context resolves no relative URLs and has no system fonts, so a
 * file:// or relative reference means every family silently falls back and
 * Arabic prints as disconnected boxes — with no error thrown anywhere. Serving
 * them properly here is what makes this gate representative of production.
 */
function servePublic(): Promise<{ origin: string; close: () => Promise<void> }> {
  const root = path.join(__dirname, '..', 'public');
  const MIME: Record<string, string> = {
    '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
    '.css': 'text/css', '.js': 'text/javascript',
  };
  const server = createServer((req, res) => {
    const rel = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(root, rel);
    // Path-traversal guard: a request for ../../.env must not read it.
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    console.log(`[gate:http] 200 ${rel}${process.env.GATE_NO_CORS ? ' (no ACAO)' : ''}`);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      // GATE_NO_CORS=1 reproduces the failure deliberately, so the diagnosis is
      // a controlled experiment rather than a coincidence.
      ...(process.env.GATE_NO_CORS ? {} : { 'Access-Control-Allow-Origin': '*' }),
      // CORS matters here and is easy to miss: page.setContent gives the
      // document an OPAQUE origin (about:blank), so every font fetch is
      // cross-origin, and CSS @font-face is CORS-restricted by spec. Without
      // this header Chromium refuses the font and falls back — silently.
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/**
 * Structural read of the PDF, enough to tell a text document from a picture.
 *
 * Chromium writes object streams, so content operators are compressed and not
 * greppable — but the font and image DICTIONARIES stay in the clear, and they
 * are what actually settles the question.
 */
function inspectPdf(buf: Buffer) {
  const raw = buf.toString('latin1');
  const count = (re: RegExp) => (raw.match(re) || []).length;
  return {
    bytes: buf.length,
    pages: count(/\/Type\s*\/Page[^s]/g),
    // CID-keyed composite fonts. Arabic CANNOT be represented in a simple
    // font, so a real Arabic text layer implies at least one of these.
    type0Fonts: count(/\/Type0/g),
    fontObjects: count(/\/Type\s*\/Font/g),
    embeddedFontFiles: count(/\/FontFile2|\/FontFile3/g),
    // THE discriminator for ATS extraction. A subset font's internal glyph ids
    // are arbitrary; /ToUnicode is the CMap that maps them back to real Unicode
    // codepoints. Without it a PDF can LOOK perfect and still extract as
    // mojibake — which for an Arabic CV is the difference between a parseable
    // application and a rejected one.
    toUnicodeMaps: count(/\/ToUnicode/g),
    // A rasterised "CV" is one page-sized image per page and no fonts.
    images: count(/\/Subtype\s*\/Image/g),
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const profile = structuredClone(SAMPLE_PROFILE) as Profile;
  if (profile.experiences?.[0]) {
    profile.experiences[0].responsibilities = [
      ...HOSTILE_BULLETS,
      ...(profile.experiences[0].responsibilities || []),
    ];
  }

  const presetId = process.env.GATE_PRESET || 'classic-professional';
  const preset = PRESETS[presetId as keyof typeof PRESETS];
  if (!preset) throw new Error(`unknown preset: ${presetId}`);

  const document = DocumentSchema.parse({
    ...preset,
    id: 'cv-gate-doc',
    userId: 'cv-gate',
    profileId: profile.id,
    type: 'cv',
    title: 'CV Gate',
    language: 'ar',
    preset: presetId,
    profile,
    isPublic: false,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  });

  const { origin, close } = await servePublic();
  console.log(`[gate] static origin ${origin}`);

  const html = await buildCvHtml({ profile, document, language: 'ar', watermark: false, origin });
  fs.writeFileSync(path.join(OUT_DIR, 'cv.html'), html, 'utf8');
  console.log(`[gate] html ${html.length} bytes`);

  // Sanity: the fixture's Arabic name must actually be in the markup. Catches a
  // structurally-valid-but-empty render before we spend Chromium on it.
  const name = profile.fullName?.ar || '';
  console.log(`[gate] name "${name}" present in html: ${html.includes(name)}`);
  console.log(`[gate] blocks: ${document.blocks.length}`);

  const browser = await launchCvBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
    await page.evaluate(async () => {
      await (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready;
    });

    // Which font families did the browser ACTUALLY load? An empty list here is
    // the silent-tofu failure mode, and it is the one worth naming out loud.
    const loadedFaces = await page.evaluate(() => {
      const out: string[] = [];
      (document as unknown as { fonts: Set<{ family: string; weight: string; status: string }> })
        .fonts.forEach((f) => out.push(`${f.family}:${f.weight}:${f.status}`));
      return out;
    });
    console.log(`[gate] font faces loaded: ${loadedFaces.length}`);
    console.log(`[gate]   ${loadedFaces.slice(0, 8).join(', ')}${loadedFaces.length > 8 ? ' …' : ''}`);

    const png = await page.screenshot({ fullPage: true, type: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'cv.png'), png);
    console.log(`[gate] png  ${(png.length / 1024).toFixed(0)} KB → .cv-gate-out/cv.png`);

    const pdfData = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      margin: { top: '0', bottom: '0', left: '0', right: '0' },
    });
    const pdf = Buffer.from(pdfData);
    fs.writeFileSync(path.join(OUT_DIR, 'cv.pdf'), pdf);

    const info = inspectPdf(pdf);
    console.log('');
    console.log('[gate] ── PDF STRUCTURE ─────────────────────────');
    console.log(`[gate] bytes              ${info.bytes}`);
    console.log(`[gate] pages              ${info.pages}`);
    console.log(`[gate] /Type0 CID fonts   ${info.type0Fonts}   <- Arabic text layer requires >0`);
    console.log(`[gate] font objects       ${info.fontObjects}`);
    console.log(`[gate] embedded font files${String(info.embeddedFontFiles).padStart(3)}`);
    console.log(`[gate] /ToUnicode CMaps    ${info.toUnicodeMaps}   <- extraction to real Unicode requires >0`);
    console.log(`[gate] images             ${info.images}   <- a rasterised CV would be ~1 per page`);
    console.log('[gate] ──────────────────────────────────────────');

    const textLayerOk =
      info.type0Fonts > 0 && info.embeddedFontFiles > 0 && info.toUnicodeMaps > 0 && info.images === 0;
    console.log('');
    console.log(textLayerOk
      ? '[gate] ✅ TEXT LAYER: real embedded CID fonts — an ATS can extract this.'
      : '[gate] ❌ TEXT LAYER: no CID fonts found — this would be a picture of a CV.');
    console.log('[gate] 👁  NOW LOOK AT .cv-gate-out/cv.png — code cannot judge Arabic shaping.');
  } finally {
    await browser.close().catch(() => {});
    await close();
  }
}

main().catch((e) => {
  console.error('[gate] FAILED', e);
  process.exit(1);
});
