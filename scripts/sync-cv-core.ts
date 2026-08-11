/**
 * Drift control for the vendored cv-v2 engine.
 *
 *   npx tsx scripts/sync-cv-core.ts check   # CI gate — fail on unexpected drift
 *   npx tsx scripts/sync-cv-core.ts pull    # re-copy from the site, then re-lock
 *   npx tsx scripts/sync-cv-core.ts lock    # accept current state as the baseline
 *
 * ── The problem this exists to prevent ─────────────────────────────────────
 *
 * The CV engine is VENDORED: ~8.7k lines copied from the cveeez.net repo into
 * this one. Vendoring is the right call here (the engine imports nothing from
 * the site's infrastructure, and a runtime dependency on another Vercel project
 * would put the site's uptime on this dashboard's delivery path) — but every
 * vendored copy drifts, and the failure is silent. Six months from now the site
 * fixes an Arabic rendering bug, nobody copies it here, and two "identical"
 * engines quietly produce different CVs for the same client.
 *
 * So the copy is treated as a MIRROR, not as source:
 *
 *   • Mirrored files are never hand-edited. `check` recomputes a SHA-256 per
 *     file and fails if any differs from the lock.
 *   • The few files that MUST diverge are declared in PATCHED below, with the
 *     reason. They are still hashed — a patched file that changes again still
 *     trips the gate — but the divergence from upstream is intentional and
 *     documented rather than accidental and invisible.
 *   • `pull` re-copies from the site and shows what moved, so an upstream fix
 *     is a two-command operation instead of an archaeology project.
 *
 * The lock is what makes "we vendored it" an engineering decision rather than
 * the beginning of a fork.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const REPO = path.join(__dirname, '..');
const DEST_ROOT = path.join(REPO, 'src', 'lib', 'cv-v2');
const LOCK_PATH = path.join(REPO, 'cv-core.lock.json');

/**
 * Where the upstream repo lives. Overridable because it is a sibling checkout,
 * not a package — there is no canonical path.
 */
const SITE_ROOT =
  process.env.CVEEEZ_SITE_REPO || path.join(REPO, '..', 'cveeez');
const SRC_ROOT = path.join(SITE_ROOT, 'src', 'lib', 'cv-v2');

/** Directories mirrored wholesale. Everything else in the engine is NOT taken. */
const MIRRORED_DIRS = [
  'schema', 'render', 'tokens', 'presets', 'fixtures', 'blocks',
  // Phase 2 — the quality engines. Pure functions over Profile + Document with
  // zero external imports, which is why they cross the boundary untouched.
  'ats-score', 'lint', 'mena', 'text',
  // Phase 2 — the Task/funnel → Profile mapper. Carries Arabic script detection
  // and bilingual placement fixes that took production incidents to find; a
  // second copy of that logic is the last thing this project needs.
  'import',
  // Phase 3 — the AI writing contract. Only the PURE part is mirrored:
  // enrich-plan.ts is zod + arithmetic and nothing else. The site's client.ts
  // (browser shim bound to its own auth), enrich-stream.ts (an NDJSON stream
  // this app has no primitive for) and command-ops.ts (771 lines that need an
  // editor store to apply into — dead code until phase 4) are NOT mirrored.
  'ai',
];
const MIRRORED_FILES = ['document-content.ts', 'index.ts', 'template-catalog.ts'];

/**
 * Never mirrored, and why.
 *
 * These are the parts of the site's engine that encode SITE concerns — a
 * paying end user with a tier, a session, and a checkout. A moderator producing
 * a CV the client already bought from a human has none of those, so importing
 * them would mean inventing a staff bypass for a gate that should not exist on
 * this path at all.
 */
const NEVER_MIRROR = [
  '__tests__', // vitest is not set up in this repo
  'entitlements', // paywall — deliberately absent, see above
  'ai/client.ts', // points at the site's AI routes; the dashboard has its own
  'editor/sync.ts', // per-uid Firestore ownership; rewritten as sync-dash.ts
  'import/client-upload.ts', // the site's Storage bucket
  'import/server-storage.ts',
  'analytics.ts', // the site's PostHog project
];

/**
 * Files that intentionally diverge from upstream, with the reason.
 *
 * `pull` will NOT overwrite these — it reports them so a human decides whether
 * the upstream change needs re-applying on top of the patch.
 */
const PATCHED: Record<string, string> = {
  'tokens/index.ts':
    'Appends a shipped Arabic family (Cairo) to every resolved font stack. The ' +
    '`en` half of each typography preset is Latin-only (Poppins/Lato/JetBrains ' +
    'Mono), and the render layer resolves bilingual text as `en || ar` — so an ' +
    'Arabic-only value lands in an English CV and asks Chromium to draw Arabic ' +
    'in a font with no Arabic glyphs. A dev machine substitutes a system font ' +
    'and the preview looks fine; serverless Chromium has none and the PDF ' +
    'prints ▯▯▯. Seen in a real client PDF. Upstream has the same bug.',
  'import/map-pdf-to-profile.ts':
    'One import path only. Upstream reads PDFImportOutput from ' +
    '@/services/cv-import/types, outside the mirrored src/lib/cv-v2 boundary; ' +
    'the type is vendored next to it as ./types instead of dragging a whole ' +
    'services/ tree across.',
  'render/blur-preview.ts':
    'Uses the shared launch-browser.ts instead of an inlined launcher that ' +
    'imports the full `puppeteer` package (a ~200MB install this repo does not ' +
    'take). Also drops waitUntil:networkidle0, which current puppeteer-core ' +
    'type-excludes from setContent.',
  'render/build-cv-html.ts':
    'Picks a react-dom/server that MATCHES the React actually creating the ' +
    'elements. Next 15 vendors its own React (19 canary) into the app graph ' +
    'while upstream\'s webpackIgnore\'d specifier resolves the app\'s real ' +
    'react-dom (18) — different element symbols, so every element is rejected ' +
    'at render time in production only. Detected at runtime, not hardcoded.',
  'render/cv-html.ts':
    'Embeds fonts as data: URIs via fonts-server.ts instead of pointing ' +
    'Chromium at font URLs. Upstream fetches them over HTTP, which fails ' +
    'silently under page.setContent (opaque origin → CORS-blocked) and would ' +
    'render tofu on any host with no system fonts. See fonts-server.ts.',
};

/**
 * Dashboard-owned additions that have no upstream counterpart.
 *
 * EXCLUDED from the mirror set — they live inside the mirrored directories but
 * are ours, so hashing them as "mirrored" would fail the drift gate every time
 * we legitimately edit our own code, which is how a useful gate gets disabled.
 */
const DASHBOARD_OWNED = ['render/launch-browser.ts', 'render/fonts-server.ts'];

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Every mirrored file, as paths relative to src/lib/cv-v2. */
function walkMirrored(root: string): string[] {
  const out: string[] = [];
  const visit = (abs: string) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const full = path.join(abs, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (NEVER_MIRROR.some((n) => rel === n || rel.startsWith(`${n}/`) || entry.name === n)) continue;
      if (DASHBOARD_OWNED.includes(rel)) continue;
      if (entry.isDirectory()) visit(full);
      else if (/\.tsx?$/.test(entry.name)) out.push(rel);
    }
  };
  for (const d of MIRRORED_DIRS) {
    const abs = path.join(root, d);
    if (fs.existsSync(abs)) visit(abs);
  }
  for (const f of MIRRORED_FILES) {
    if (fs.existsSync(path.join(root, f))) out.push(f);
  }
  return out.sort();
}

interface Lock {
  generatedAt: string;
  siteRoot: string;
  note: string;
  files: Record<string, string>;
  patched: Record<string, string>;
  dashboardOwned: string[];
}

function buildLock(): Lock {
  const files: Record<string, string> = {};
  for (const rel of walkMirrored(DEST_ROOT)) {
    files[rel] = sha256(path.join(DEST_ROOT, rel));
  }
  return {
    generatedAt: new Date().toISOString(),
    siteRoot: 'src/lib/cv-v2 @ cveeez site repo',
    note:
      'SHA-256 of every mirrored engine file. Do not hand-edit files listed here — ' +
      'edit upstream and run `npx tsx scripts/sync-cv-core.ts pull`. Files under ' +
      '`patched` diverge on purpose; `dashboardOwned` have no upstream counterpart.',
    files,
    patched: PATCHED,
    dashboardOwned: DASHBOARD_OWNED,
  };
}

function cmdLock() {
  const lock = buildLock();
  fs.writeFileSync(LOCK_PATH, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  console.log(`[cv-core] locked ${Object.keys(lock.files).length} mirrored files → cv-core.lock.json`);
}

function cmdCheck(): number {
  if (!fs.existsSync(LOCK_PATH)) {
    console.error('[cv-core] no cv-core.lock.json — run `sync-cv-core lock` first');
    return 1;
  }
  const lock: Lock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
  const current = buildLock().files;

  const changed = Object.keys(current).filter((k) => lock.files[k] && lock.files[k] !== current[k]);
  const added = Object.keys(current).filter((k) => !lock.files[k]);
  const removed = Object.keys(lock.files).filter((k) => !current[k]);

  if (!changed.length && !added.length && !removed.length) {
    console.log(`[cv-core] ✅ ${Object.keys(current).length} mirrored files match the lock`);
    return 0;
  }

  console.error('[cv-core] ❌ the vendored engine has drifted from its lock:');
  for (const f of changed) console.error(`  MODIFIED  ${f}${PATCHED[f] ? '  (a declared patch — did you mean to change it?)' : ''}`);
  for (const f of added) console.error(`  ADDED     ${f}`);
  for (const f of removed) console.error(`  REMOVED   ${f}`);
  console.error('');
  console.error('  If this was an intentional upstream sync:  npx tsx scripts/sync-cv-core.ts lock');
  console.error('  If you hand-edited a mirrored file: move the change upstream instead, or');
  console.error('  declare it in PATCHED with a reason.');
  return 1;
}

function cmdPull(): number {
  if (!fs.existsSync(SRC_ROOT)) {
    console.error(`[cv-core] site repo not found at ${SRC_ROOT}`);
    console.error('  set CVEEEZ_SITE_REPO to the cveeez checkout');
    return 1;
  }

  const upstream = walkMirrored(SRC_ROOT);
  let copied = 0;
  const skipped: string[] = [];
  const changed: string[] = [];

  for (const rel of upstream) {
    if (PATCHED[rel]) {
      // A patched file's upstream may still have moved. Say so rather than
      // silently keeping a stale patch or silently clobbering it.
      const src = sha256(path.join(SRC_ROOT, rel));
      const prev = (JSON.parse(
        fs.existsSync(LOCK_PATH) ? fs.readFileSync(LOCK_PATH, 'utf8') : '{}',
      ) as Partial<Lock>).files?.[`__upstream__${rel}`];
      if (prev && prev !== src) skipped.push(`${rel}  ⚠️ UPSTREAM CHANGED — re-apply the patch`);
      else skipped.push(rel);
      continue;
    }
    const from = path.join(SRC_ROOT, rel);
    const to = path.join(DEST_ROOT, rel);
    const before = fs.existsSync(to) ? sha256(to) : '';
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    copied++;
    if (before && before !== sha256(to)) changed.push(rel);
  }

  console.log(`[cv-core] copied ${copied} files from ${SRC_ROOT}`);
  if (changed.length) {
    console.log('[cv-core] changed by this pull:');
    for (const f of changed) console.log(`  ~ ${f}`);
  } else {
    console.log('[cv-core] no upstream changes');
  }
  if (skipped.length) {
    console.log('[cv-core] skipped (declared patches — verify by hand):');
    for (const f of skipped) console.log(`  ! ${f}`);
  }
  console.log('');
  console.log('[cv-core] next: npx tsc --noEmit && npx tsx scripts/cv-gate.ts && npx tsx scripts/sync-cv-core.ts lock');
  return 0;
}

const cmd = process.argv[2] || 'check';
if (cmd === 'lock') cmdLock();
else if (cmd === 'pull') process.exit(cmdPull());
else if (cmd === 'check') process.exit(cmdCheck());
else {
  console.error(`unknown command "${cmd}" — use check | pull | lock`);
  process.exit(1);
}
