/**
 * Force a CV document to be rebuilt from the task's CURRENT data, then look.
 *
 *   npx tsx scripts/e2e-regenerate.ts <email> <password> <taskDocId>
 *
 * /api/cv/create reuses an existing document unless force is set. That is right
 * — it protects a moderator's edits — but it also means every harvest fix is
 * invisible on a task whose CV was generated before the fix. Two rounds of
 * "quality still isn't better" came down to exactly this.
 */

import fs from 'fs';
import path from 'path';
import puppeteer, { type Page } from 'puppeteer-core';

const BASE = process.env.E2E_BASE || 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function chromePath(): string {
  const c = [
    `${process.env['ProgramFiles']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['ProgramFiles(x86)']}/Google/Chrome/Application/chrome.exe`,
    `${process.env['LOCALAPPDATA']}/Google/Chrome/Application/chrome.exe`,
  ].find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!c) throw new Error('no Chrome found');
  return c;
}

async function main() {
  const [email, password, taskId] = process.argv.slice(2);
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: false,
    defaultViewport: { width: 1500, height: 1400 },
    userDataDir: path.join(OUT, 'chrome-profile'),
    args: ['--no-sandbox'],
    protocolTimeout: 240_000,
  });
  const page: Page = await browser.newPage();

  const calls: string[] = [];
  // Time each call. A 504 tells you the platform gave up; only the ELAPSED time
  // tells you what ceiling it gave up at, which is the number that decides
  // whether the work must be split across requests.
  const started = new Map<string, number>();
  page.on('request', (r) => { if (r.url().includes('/api/cv/')) started.set(r.url(), Date.now()); });
  // The write's own violations. 'wrote but did not apply' is the gate doing its
  // job OR a false positive, and only the reasons tell you which.
  page.on('response', async (r) => {
    if (!r.url().endsWith('/api/cv/write') || r.status() !== 200) return;
    const b = await r.json().catch(() => null);
    const v = b?.violations ?? [];
    console.log('violations:', v.length);
    for (const x of v.slice(0, 8)) console.log('   -', JSON.stringify(x).slice(0, 200));
  });

  page.on('response', (r) => {
    const u = r.url();
    if (!u.includes('/api/cv/')) return;
    const t0 = started.get(u);
    const secs = t0 ? ` (${((Date.now() - t0) / 1000).toFixed(0)}s)` : '';
    calls.push(`${r.status()} ${u.replace(BASE, '').split('?')[0]}${secs}`);
  });

  /**
   * Add `force: true` to the page's OWN create call, rather than hunting for
   * the «أعد الإنشاء» button.
   *
   * Three attempts at matching that label failed — alef forms, diacritics, an
   * icon splitting the text nodes, and a toolbar that renders late. Every one
   * of those is a property of my selector, not of the feature, and none of them
   * is what this script is meant to be testing. Rewriting the request tests the
   * rebuild itself: same session, same token, same route.
   */
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (!req.url().includes('/api/cv/create') || req.method() !== 'POST') {
      void req.continue();
      return;
    }
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(req.postData() || '{}');
    } catch { /* a create call with an unreadable body is not ours to fix */ }
    void req.continue({ postData: JSON.stringify({ ...body, force: true }) });
    console.log('→ forced a rebuild on /api/cv/create');
  });

  try {
    await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(6_000);
    if (page.url().includes('/login')) {
      const fill = (sel: string, val: string) =>
        page.evaluate((s, v) => {
          const el = document.querySelector(s) as HTMLInputElement;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }, sel, val);
      await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
      await sleep(2_000);
      await fill('input[type="email"]', email);
      await fill('input[type="password"]', password);
      await page.click('button[type="submit"]');
      for (let i = 0; i < 40 && page.url().includes('/login'); i++) await sleep(1_000);
    }

    await page.goto(`${BASE}/dashboard/tasks/${taskId}/cv`, { waitUntil: 'domcontentloaded', timeout: 60_000 });

    // POLL for the toolbar instead of guessing how long it takes. A fixed 20 s
    // wait ran while only the sidebar existed, so the search reported the CV
    // page's own buttons as absent — they had simply not rendered yet.
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      await sleep(3_000);
      ready = await page.evaluate(() =>
        [...document.querySelectorAll('button, a')].some((e) =>
          /الانشاء/.test((e.textContent || '').replace(/[أإآ]/g, 'ا'))));
    }
    console.log(`toolbar ready: ${ready}`);

    // The interception above already forced the rebuild during page load.
    //
    // WAIT FOR THE WRITE, don't guess at it. A fixed 45 s window closed before
    // /api/cv/write had answered and the run reported no write call at all —
    // which reads exactly like the auto-write never fired. It fires
    // immediately; it is the model that takes a minute, plus a 20 s retry when
    // the first attempt hits a busy pool.
    /**
     * Wait on the PAGE's own indicator, not on the response list.
     *
     * `calls` records responses, so an in-flight request is invisible to it —
     * the previous version waited 200 s, saw no write RESPONSE, and reported
     * "no write call" while the header was plainly showing «بنعيد صياغة
     * السيرة» in the very screenshot it captured. The request had not come
     * back yet, which is the one state that mattered.
     *
     * The route now allows 300 s and the client adds a 20 s retry, so the
     * ceiling here is above both. The header is the signal the page itself
     * trusts, so trust the same one.
     */
    const deadline = Date.now() + 330_000;
    while (Date.now() < deadline) {
      await sleep(5_000);
      if (calls.some((c) => c.includes('/api/cv/write/apply'))) break;
      const writing = await page.evaluate(() =>
        /بنعيد صياغة السيرة/.test(document.body.innerText));
      // Started and finished — either applied, or given up and left the draft.
      if (!writing && calls.some((c) => c.includes('/api/cv/write'))) break;
    }


    await page.screenshot({ path: path.join(OUT, 'regenerated.png') as `${string}.png` });
    console.log('calls:', [...new Set(calls)].join(', '));
    console.log('screenshot -> .e2e-out/regenerated.png');
  } catch (e) {
    console.error('FAILED:', e instanceof Error ? e.message : e);
    await page.screenshot({ path: path.join(OUT, 'regenerated.png') as `${string}.png` }).catch(() => {});
  } finally {
    await browser.close().catch(() => {});
  }
}

main().then(() => process.exit(0));
