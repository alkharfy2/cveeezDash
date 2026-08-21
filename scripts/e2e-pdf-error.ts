/**
 * Print the SERVER's own reason for a failing PDF render.
 *
 *   npx tsx scripts/e2e-pdf-error.ts <email> <password> <taskDocId>
 *
 * The sweep can only see a status code, and "500" is not a diagnosis. Both PDF
 * routes return `{ error, detail }` on failure, so this logs in as a real user,
 * calls them with a real document and a real ID token, and prints the body.
 *
 * Fast on purpose: no editor, no AI tools, no waiting on model calls.
 */

import fs from 'fs';
import path from 'path';
import puppeteer, { type Page } from 'puppeteer-core';

const BASE = process.env.E2E_BASE || 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');

function chromePath(): string {
  const c = [
    `${process.env['ProgramFiles']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['LOCALAPPDATA']}\\Google\\Chrome\\Application\\chrome.exe`,
  ].find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (!c) throw new Error('no Chrome found');
  return c;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login(page: Page, email: string, password: string) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await sleep(6_000);
  // The profile is persistent, so an already-authenticated run is redirected
  // off /login before the form exists. Typing into that absent form threw
  // "Illegal invocation" — a null receiver, not an app fault.
  if (!page.url().includes('/login')) {
    console.log('already signed in');
    return;
  }
  await page.waitForSelector('input[type="email"]', { timeout: 30_000 });
  await sleep(2_500);
  const fill = (sel: string, val: string) =>
    page.evaluate((s, v) => {
      const el = document.querySelector(s) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, sel, val);
  await fill('input[type="email"]', email);
  await fill('input[type="password"]', password);
  await sleep(400);
  await page.click('button[type="submit"]');
  for (let i = 0; i < 40 && page.url().includes('/login'); i++) await sleep(1_000);
}

async function main() {
  const [email, password, taskId] = process.argv.slice(2);
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: false,
    defaultViewport: { width: 1400, height: 900 },
    userDataDir: path.join(OUT, 'chrome-profile'),
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  const DL = path.join(OUT, 'pdf-check');
  fs.rmSync(DL, { recursive: true, force: true });
  fs.mkdirSync(DL, { recursive: true });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });

  try {
    await login(page, email, password);
    // Go through the EDITOR, not the preview page. They call different routes
    // (/api/cv-v2/render-pdf vs /api/cv/render) and only the preview one has
    // been seen working — a green sweep on one says nothing about the other.
    await page.goto(`${BASE}/dashboard/tasks/${taskId}/cv`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(20_000);
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button, a')].find((e) => (e.textContent || '').includes('افتح المحرر'));
      (b as HTMLElement)?.click();
    });
    await sleep(20_000);
    console.log('at', page.url().replace(BASE, ''));

    // Click the real button and read the real response. Reconstructing the
    // request by hand would test my reconstruction, not the app.
    const bodies: string[] = [];
    page.on('response', async (res) => {
      const u = res.url();
      if (!u.includes('/api/cv/render') && !u.includes('/api/cv-v2/render-pdf')) return;
      if (res.status() < 400) {
        // The fit pass reports its own measurement here; a page that did not
        // collapse looks identical to a fit pass that never ran without it.
        const fit = res.headers()['x-cv-fit'];
        bodies.push(`${res.status()} ${u.replace(BASE, '')} — OK${fit ? ` [${fit}]` : ''}`);
        return;
      }
      const body = await res.text().catch(() => '<unreadable>');
      bodies.push(`${res.status()} ${u.replace(BASE, '')}\n      ${body.slice(0, 600)}`);
    });

    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button, a')]
        .filter((e) => /(^|\s)PDF/.test((e.textContent || '').trim()))
        .sort((a, c) => (a.textContent || '').length - (c.textContent || '').length)[0];
      (b as HTMLElement)?.click();
    });
    await sleep(8_000);
    // Answer the mixed-language dialog by choosing ARABIC. English is the
    // recommended button and the easy pass; Arabic is the path that breaks —
    // it needs the embedded fonts, and when they are missing it does not error,
    // it silently prints boxes.
    const choice = await page.evaluate(() => {
      // English: the language the CV is actually WRITTEN in. Exporting the
      // Arabic variant and diffing it against an English source CV compares two
      // different documents — which is what made the first comparison report
      // 151 'lost' terms that were plainly on the page.
      const b = [...document.querySelectorAll('button')]
        .find((x) => /نزّلها بالإنجليزي|موصى به/.test(x.textContent || ''));
      if (!b) return null;
      (b as HTMLElement).click();
      return (b.textContent || '').trim();
    });
    console.log('language choice:', choice ?? '(no dialog — document is single-language)');
    await sleep(45_000);

    console.log('\n══ PDF ROUTE RESPONSES ══');
    bodies.length ? bodies.forEach((b) => console.log(`  ${b}`)) : console.log('  (no PDF request was made)');

    // A 200 is not the deliverable; the file is. Check that the glyphs a client
    // would see are actually carried in it.
    console.log('\n══ THE FILE ══');
    const got = fs.readdirSync(DL).filter((f) => f.endsWith('.pdf'));
    if (!got.length) {
      console.log('  ✗ no PDF on disk');
    } else {
      for (const f of got) {
        const buf = fs.readFileSync(path.join(DL, f));
        const s = buf.toString('latin1');
        const embedded = (s.match(/\/FontFile\d?/g) || []).length;
        const fonts = [...new Set([...s.matchAll(/\/BaseFont\s*\/([A-Za-z0-9+#-]+)/g)].map((m) => m[1]))];
        console.log(`  ${f}  ${(buf.length / 1024).toFixed(0)} KB`);
        console.log(`    pages    : ${(s.match(/\/Type\s*\/Page[^sR]/g) || []).length}`);
        console.log(`    embedded : ${embedded} FontFile stream(s) ${embedded ? '✅' : '✗ glyphs would render as boxes'}`);
        console.log(`    faces    : ${fonts.slice(0, 6).join(', ') || '(none)'}`);
        // Deliberately NOT judging Arabic from font names. This check used to
        // report "NO Arabic face — expect boxes" on a file whose Arabic was
        // flawless: the Arabic face is embedded as a subsetted CID font, whose
        // /BaseFont name carries neither "Cairo" nor "Arabic" nor anything else
        // worth matching. A name-based verdict on a client deliverable is a
        // false alarm waiting to happen — so look at it instead:
        if (/-ar\.pdf$/.test(f)) {
          console.log(`    arabic   : run \`npx tsx scripts/look-at-pdf.ts "${path.join(DL, f)}"\` and LOOK`);
        }
      }
    }
    await page.screenshot({ path: path.join(OUT, 'pdf-error.png') as `${string}.png` });
  } catch (e) {
    console.error('FAILED:', e instanceof Error ? e.message : e);
  } finally {
    await browser.close().catch(() => {});
  }
}

main().then(() => process.exit(0));
