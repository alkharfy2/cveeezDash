/**
 * Drive the real dashboard in a real browser and exercise the CV editor.
 *
 *   npx tsx scripts/e2e-cv-editor.ts <email> <password> <taskDocId>
 *
 * Written because every serious defect in this feature so far — silent tofu
 * fonts, a React realm mismatch, a shadowed `document`, six missing routes, a
 * cached user with no methods — was invisible to the typechecker and to the
 * build, and only appeared when something actually ran. The owner has been the
 * one clicking; this does the clicking instead.
 *
 * Not headless: the point is to SEE it, and screenshots are written to
 * .e2e-out/ so the run leaves evidence rather than a verdict.
 *
 * Credentials are passed in and never written to disk.
 */

import fs from 'fs';
import path from 'path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

const BASE = process.env.E2E_BASE || 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');

function chrome(): string {
  const c = [
    `${process.env['ProgramFiles']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['LOCALAPPDATA']}\\Google\\Chrome\\Application\\chrome.exe`,
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!c) throw new Error('no Chrome found');
  return c;
}

/** Everything the page complains about, so a silent failure cannot stay silent. */
const errors: string[] = [];
const failedRequests: string[] = [];

async function shot(page: Page, name: string) {
  const p = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: p as `${string}.png`, fullPage: false });
  console.log(`   📷 ${name}.png`);
}

async function login(page: Page, email: string, password: string) {
  console.log('→ login');
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('input[type="email"], input[name="email"]', { timeout: 30_000 });
  // Let the form settle. `page.type` failed with "Node is detached from
  // document" because React re-rendered the input between the query and the
  // keystrokes.
  await new Promise((r) => setTimeout(r, 2_500));

  /**
   * Fill a React-controlled input.
   *
   * Setting `.value` directly does not work: React tracks the previous value on
   * the DOM node and swallows the change event as a no-op. Going through the
   * prototype's native setter defeats that tracker, and then a bubbling `input`
   * event makes React see a real user edit.
   */
  const fill = async (selector: string, value: string) => {
    await page.evaluate((sel, val) => {
      const el = document.querySelector(sel) as HTMLInputElement | null;
      if (!el) throw new Error(`no element for ${sel}`);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  };

  await fill('input[type="email"], input[name="email"]', email);
  await fill('input[type="password"], input[name="password"]', password);
  await new Promise((r) => setTimeout(r, 500));
  await Promise.all([
    page.click('button[type="submit"]'),
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {}),
  ]);
  // The app redirects client-side; poll rather than trust one navigation event.
  for (let i = 0; i < 30; i++) {
    if (!page.url().includes('/login')) break;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  console.log(`   at ${page.url()}`);
  await shot(page, '01-after-login');
  if (page.url().includes('/login')) throw new Error('login did not leave /login');
}

/** Click a button by its visible text; returns false when there is no such button. */
async function clickText(page: Page, text: string): Promise<boolean> {
  const clicked = await page.evaluate((t) => {
    const els = [...document.querySelectorAll('button, a')];
    const el = els.find((e) => (e.textContent || '').trim().includes(t));
    if (!el) return false;
    (el as HTMLElement).click();
    return true;
  }, text);
  return clicked;
}

async function main() {
  const [email, password, taskId] = process.argv.slice(2);
  if (!email || !password || !taskId) {
    console.error('usage: npx tsx scripts/e2e-cv-editor.ts <email> <password> <taskDocId>');
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });

  const browser: Browser = await puppeteer.launch({
    executablePath: chrome(),
    headless: false,
    defaultViewport: { width: 1600, height: 950 },
    // A PERSISTENT profile directory, not the default throwaway one. Firebase
    // Auth persists the session in IndexedDB, and a fresh incognito-style
    // profile reports 'Failed to access storage' — the login succeeds, then the
    // very next full navigation lands back on /login because the session was
    // never stored. That reads exactly like an auth bug in the app and is not.
    userDataDir: path.join(OUT, 'chrome-profile'),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const t = m.text();
      // Browser extensions and third-party noise are not our bugs.
      if (/chrome-extension|favicon/.test(t)) return;
      errors.push(t);
    }
  });
  page.on('requestfailed', (r) => failedRequests.push(`${r.method()} ${r.url()} — ${r.failure()?.errorText}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/')) {
      failedRequests.push(`${r.status()} ${r.url().replace(BASE, '')}`);
    }
  });

  try {
    await login(page, email, password);

    console.log('→ open the CV page');
    const cvUrl = `${BASE}/dashboard/tasks/${taskId}/cv`;
    await page.goto(cvUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    // Firebase restores the session asynchronously on a fresh page load, so an
    // immediate check sees a logged-out app that is about to log itself in.
    await new Promise((r) => setTimeout(r, 8_000));
    if (page.url().includes('/login')) {
      console.log('   bounced to /login — session did not survive the navigation, retrying');
      await login(page, email, password);
      await page.goto(cvUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await new Promise((r) => setTimeout(r, 8_000));
    }
    await new Promise((r) => setTimeout(r, 10_000)); // the create call + first render
    await shot(page, '02-cv-page');
    console.log(`   at ${page.url()}`);

    console.log('→ open the editor');
    const opened = await clickText(page, 'افتح المحرر');
    console.log(`   button found: ${opened}`);
    await new Promise((r) => setTimeout(r, 15_000));
    await shot(page, '03-editor');
    console.log(`   at ${page.url()}`);

    // Downloads land on disk so "did a PDF actually come out?" is answered by a
    // file, not by the absence of an error.
    const dl = path.join(OUT, 'downloads');
    fs.mkdirSync(dl, { recursive: true });
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: dl,
      eventsEnabled: true,
    });

    /**
     * Dismiss whatever dialog the click opened.
     *
     * The first run reported four buttons "not found" — they were fine; a
     * language-choice modal from the PDF button was covering them. A modal left
     * open makes every later step a false negative.
     */
    const dismiss = async () => {
      const hit = await page.evaluate(() => {
        const prefer = ['نزّلها بالإنجليزي', 'موصى به', 'تأكيد', 'تمام', 'إلغاء', 'Close'];
        for (const t of prefer) {
          const el = [...document.querySelectorAll('button')]
            .find((b) => (b.textContent || '').includes(t));
          if (el) { (el as HTMLElement).click(); return t; }
        }
        return null;
      });
      if (hit) console.log(`     (dismissed via "${hit}")`);
      await page.keyboard.press('Escape').catch(() => {});
      await new Promise((r) => setTimeout(r, 2_000));
    };

    for (const label of ['PDF', 'Word', 'رسالة تقديم', 'تقييم السيرة', 'فحص السوق', 'اكتب عن نفسك']) {
      const before = failedRequests.length;
      const found = await clickText(page, label);
      await new Promise((r) => setTimeout(r, 4_000));
      await dismiss();                       // answer the dialog, if any
      await new Promise((r) => setTimeout(r, 12_000)); // let the work finish
      const newFails = failedRequests.slice(before);
      console.log(`→ ${label.padEnd(14)} found=${found} newFailures=${newFails.length}`);
      newFails.forEach((f) => console.log(`     ✗ ${f.slice(0, 150)}`));
      await shot(page, `04-${label.replace(/[\s/]+/g, '-')}`);
      await dismiss();
    }

    await new Promise((r) => setTimeout(r, 5_000));
    const files = fs.existsSync(dl) ? fs.readdirSync(dl).filter((f) => !f.endsWith('.crdownload')) : [];
    console.log('\n══ DOWNLOADED FILES ════════════════════════════');
    if (!files.length) console.log('  (none — no export completed)');
    for (const f of files) {
      console.log(`  ✅ ${f}  (${(fs.statSync(path.join(dl, f)).size / 1024).toFixed(0)} KB)`);
    }
  } catch (e) {
    console.error('RUN FAILED:', e instanceof Error ? e.message : e);
    await shot(page, '99-failure').catch(() => {});
  } finally {
    console.log('\n══ CONSOLE ERRORS ══════════════════════════════');
    if (!errors.length) console.log('  (none)');
    [...new Set(errors)].slice(0, 25).forEach((e) => console.log(`  ✗ ${e.slice(0, 200)}`));

    console.log('\n══ FAILED REQUESTS ═════════════════════════════');
    if (!failedRequests.length) console.log('  (none)');
    [...new Set(failedRequests)].slice(0, 25).forEach((f) => console.log(`  ✗ ${f.slice(0, 200)}`));

    console.log(`\nscreenshots → ${OUT}`);
    await browser.close().catch(() => {});
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
