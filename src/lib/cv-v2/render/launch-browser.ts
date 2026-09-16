/**
 * Headless-Chromium launcher — DASHBOARD-OWNED, not mirrored from the site.
 *
 * The site's own render routes each inline a `launchBrowser()` whose local
 * branch does `await import('puppeteer')` — the full package, which downloads
 * its own ~200MB Chromium on install. The dashboard deliberately does NOT take
 * that dependency: it would add 200MB to every `npm ci` (local and CI) purely
 * so a developer can render a PDF on their own machine, when every developer
 * already has a Chrome or an Edge installed.
 *
 * So: puppeteer-core everywhere, and the local branch resolves a browser that
 * is already on the machine. Serverless is unchanged from the site — the exact
 * @sparticuz/chromium pairing that is proven in cveeez.net production.
 *
 * ⚠️ This file is the reason `blur-preview.ts` is a PATCHED mirror file rather
 * than a byte-identical one (see scripts/sync-cv-core.mts). If the site ever
 * unifies its launchers, re-check that patch.
 */

import fs from 'fs';
import puppeteerCore, { type Browser } from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

/**
 * Disables Chromium's font hinting so glyph positioning is resolution
 * independent — the printed PDF then matches the on-screen preview instead of
 * picking up the render host's subpixel grid. Carried over verbatim from the
 * site's launchers; it is load-bearing for preview/print parity.
 */
const SHARED_ARGS = ['--font-render-hinting=none'];

/**
 * Are we actually running on a serverless host?
 *
 * `AWS_LAMBDA_FUNCTION_NAME` is set only by a real Lambda, so it is the
 * trustworthy signal. `VERCEL` is NOT: this repo keeps a committed `.env.vercel`
 * containing `VERCEL="1"`, which Next loads locally — so the naive check made a
 * developer's `next start` try to spawn the Lambda Chromium from a Windows temp
 * path and die with a bare ENOENT. Treat `VERCEL` as corroborating evidence
 * only, and never on a desktop platform.
 */
function isServerless(): boolean {
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) return true;
  if (!process.env.VERCEL) return false;
  return process.platform !== 'win32' && process.platform !== 'darwin';
}

/**
 * Candidate paths for an already-installed browser, most-preferred first.
 *
 * Chrome before Edge only because the site's production renders run on
 * Chromium, so a developer eyeballing Arabic shaping locally should be looking
 * at the same engine. Both are Chromium — this is about matching production,
 * not about capability.
 */
function localBrowserCandidates(): string[] {
  const env = process.env.CHROME_EXECUTABLE_PATH?.trim();
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env['LOCALAPPDATA'] || '';

  return [
    // An explicit override always wins — the escape hatch for anyone whose
    // browser lives somewhere this list does not guess.
    ...(env ? [env] : []),
    // Windows
    `${pf}\\Google\\Chrome\\Application\\chrome.exe`,
    `${pf86}\\Google\\Chrome\\Application\\chrome.exe`,
    ...(local ? [`${local}\\Google\\Chrome\\Application\\chrome.exe`] : []),
    `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`,
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    // Linux
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

function resolveLocalBrowser(): string {
  const found = localBrowserCandidates().find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new Error(
      'No local Chrome/Edge found for PDF rendering. Install Google Chrome, ' +
        'or set CHROME_EXECUTABLE_PATH to a Chromium binary. ' +
        '(Production is unaffected — Vercel uses @sparticuz/chromium.)',
    );
  }
  return found;
}

/**
 * How many Chromiums may run at once on a long-lived host.
 *
 * On Vercel every render was its own function with its own memory. On the VPS
 * all renders share one container capped at 1.5GB, and a headless Chromium
 * with one A4 page costs 200–400MB — five moderators clicking Download in the
 * same minute would OOM-kill the whole dashboard, not just their PDFs. Two in
 * flight keeps the worst case under ~1.1GB; the rest queue for a few seconds.
 * Serverless keeps the old behaviour (the limit is per-instance there anyway).
 */
const MAX_CONCURRENT_BROWSERS = Number(process.env.CV_MAX_CONCURRENT_BROWSERS) || 2;
/** Longest any single render is allowed to keep a Chromium (the routes' own maxDuration is ≤ 60s). */
const MAX_BROWSER_LIFETIME_MS = 180_000;
let inFlight = 0;
const waiters: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (inFlight < MAX_CONCURRENT_BROWSERS) {
    inFlight++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waiters.push(() => {
      inFlight++;
      resolve();
    });
  });
}

function releaseSlot(): void {
  inFlight = Math.max(0, inFlight - 1);
  waiters.shift()?.();
}

/**
 * Launch a browser that works BOTH on Vercel and on a developer machine.
 *
 * Callers MUST `await browser.close()` in a `finally`. A leaked Chromium on a
 * serverless host survives into the next invocation on that warm container and
 * eventually exhausts its memory — and on the VPS it would also hold one of
 * the concurrency slots above forever.
 */
export async function launchCvBrowser(): Promise<Browser> {
  if (isServerless()) {
    return puppeteerCore.launch({
      args: [...chromium.args, ...SHARED_ARGS],
      executablePath: await chromium.executablePath(),
      headless: true,
    });
  }

  await acquireSlot();
  let browser: Browser;
  try {
    browser = await puppeteerCore.launch({
      headless: true,
      executablePath: resolveLocalBrowser(),
      // --no-sandbox is required in containers and harmless on a dev box; the
      // page content is our own server-rendered markup, never untrusted input.
      args: ['--no-sandbox', '--disable-setuid-sandbox', ...SHARED_ARGS],
    });
  } catch (e) {
    releaseSlot();
    throw e;
  }
  // The slot follows the process, not the caller: `browser.close()` and a
  // crash both end in 'disconnected', so it is released exactly once.
  //
  // Safety valve: every caller closes in a `finally`, but a render that hangs
  // inside its try (a page that never fires 'load', a wedged Chromium) would
  // hold the slot for as long as its own timeouts allow — and two of those
  // would stall every PDF on the box. After MAX_BROWSER_LIFETIME_MS the
  // process is killed, which fires 'disconnected' and frees the slot.
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(reaper);
    releaseSlot();
  };
  const reaper = setTimeout(() => {
    console.warn(`[launch-browser] Chromium alive after ${MAX_BROWSER_LIFETIME_MS / 1000}s — killing it to free its slot`);
    browser.close().catch(() => {});
    release();
  }, MAX_BROWSER_LIFETIME_MS);
  reaper.unref();
  browser.once('disconnected', release);
  return browser;
}
