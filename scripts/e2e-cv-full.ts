/**
 * Full sweep of the CV feature in a real browser.
 *
 *   npx tsx scripts/e2e-cv-full.ts <email> <password> <taskDocId>
 *
 * Walks the whole flow a moderator walks — harvest, create, template switching,
 * the AI writer, the editor, every AI tool, every export — and records what the
 * network actually did at each step.
 *
 * The reporting rule that makes this useful: a step PASSES only when it made a
 * successful API call or produced a file. "No error" is not a pass — most of
 * this feature's real defects (missing routes, a shimmed-away meter, a cached
 * user with no methods) failed quietly and looked exactly like nothing
 * happening.
 *
 * Credentials are arguments; nothing is written to disk except screenshots.
 */

import fs from 'fs';
import path from 'path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

const BASE = process.env.E2E_BASE || 'https://cveeez-dashboard.vercel.app';
const OUT = path.join(__dirname, '..', '.e2e-out');
const DL = path.join(OUT, 'downloads');

function chromePath(): string {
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

interface ApiCall { status: number; path: string; at: number }
const apiCalls: ApiCall[] = [];
const consoleErrors: string[] = [];

interface Result { step: string; ok: boolean; note: string }
const results: Result[] = [];

function record(step: string, ok: boolean, note: string) {
  results.push({ step, ok, note });
  console.log(`${ok ? '✅' : '❌'} ${step.padEnd(28)} ${note}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) as `${string}.png` });
}

/** API calls made since a marker, so each step is judged on its own traffic. */
function since(mark: number) {
  return apiCalls.filter((c) => c.at > mark);
}

async function clickText(page: Page, text: string): Promise<boolean> {
  return page.evaluate((t) => {
    const els = [...document.querySelectorAll('button, a, [role="button"]')];
    // Prefer the SHORTEST match: "PDF" must not hit "استيراد PDF".
    const hits = els.filter((e) => (e.textContent || '').trim().includes(t));
    if (!hits.length) return false;
    hits.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    (hits[0] as HTMLElement).click();
    return true;
  }, text);
}

/** Close whatever dialog is open, so the next step is not a false negative. */
async function dismiss(page: Page) {
  await page.evaluate(() => {
    const prefer = ['نزّلها بالإنجليزي', 'موصى به', 'تمام', 'حفظ', 'إغلاق', 'إلغاء', 'Close'];
    for (const t of prefer) {
      const el = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').includes(t));
      if (el) { (el as HTMLElement).click(); return; }
    }
  });
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(1_500);
}

async function login(page: Page, email: string, password: string) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForSelector('input[type="email"], input[name="email"]', { timeout: 30_000 });
  await sleep(2_500);
  const fill = (sel: string, val: string) =>
    page.evaluate((s, v) => {
      const el = document.querySelector(s) as HTMLInputElement | null;
      if (!el) throw new Error(`no ${s}`);
      // React tracks the previous value on the node and swallows a plain
      // assignment; the prototype setter defeats that tracker.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, sel, val);
  await fill('input[type="email"], input[name="email"]', email);
  await fill('input[type="password"], input[name="password"]', password);
  await sleep(500);
  await page.click('button[type="submit"]');
  for (let i = 0; i < 40 && page.url().includes('/login'); i++) await sleep(1_000);
  record('login', !page.url().includes('/login'), page.url().replace(BASE, '') || '/');
}

async function main() {
  const [email, password, taskId] = process.argv.slice(2);
  if (!email || !password || !taskId) {
    console.error('usage: npx tsx scripts/e2e-cv-full.ts <email> <password> <taskDocId>');
    process.exit(1);
  }
  fs.mkdirSync(DL, { recursive: true });

  const browser: Browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: false,
    defaultViewport: { width: 1600, height: 950 },
    // Firebase persists the session in IndexedDB; a throwaway profile reports
    // "Failed to access storage" and every navigation bounces to /login.
    userDataDir: path.join(OUT, 'chrome-profile'),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/chrome-extension|favicon|Failed to load resource/.test(t)) return;
    consoleErrors.push(t);
  });
  page.on('response', (r) => {
    const u = r.url();
    if (!u.includes('/api/')) return;
    apiCalls.push({ status: r.status(), path: u.replace(BASE, '').split('?')[0], at: Date.now() });
  });

  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });

  try {
    await login(page, email, password);

    // ── 1. The task page: harvest ─────────────────────────────────────────
    await page.goto(`${BASE}/dashboard/tasks/${taskId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(9_000);
    if (page.url().includes('/login')) { await login(page, email, password); await page.goto(`${BASE}/dashboard/tasks/${taskId}`); await sleep(9_000); }
    await shot(page, 'f01-task');

    let m = Date.now();
    const harvestOpened = await clickText(page, 'اسحب البيانات');
    await sleep(45_000); // reads the thread + attachments, several AI calls
    const harvestCalls = since(m).filter((c) => c.path.includes('/api/cv/harvest'));
    record('harvest', harvestOpened && harvestCalls.some((c) => c.status === 200),
      harvestOpened ? harvestCalls.map((c) => `${c.status} ${c.path}`).join(', ') || 'no call' : 'button not found');
    await shot(page, 'f02-harvest');
    await dismiss(page);

    // ── 2. Create + preview ────────────────────────────────────────────────
    m = Date.now();
    await page.goto(`${BASE}/dashboard/tasks/${taskId}/cv`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(20_000);
    const created = since(m).find((c) => c.path === '/api/cv/create');
    record('create service', created?.status === 200, created ? `${created.status}` : 'no /api/cv/create call');
    await shot(page, 'f03-cv-page');

    // Template switching is local — judged by the DOM, not the network.
    const tmplBefore = await page.evaluate(() => document.body.innerText.slice(0, 400));
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /خليجي رسمي|تنفيذي/.test(x.textContent || ''));
      (b as HTMLElement)?.click();
    });
    await sleep(4_000);
    const tmplAfter = await page.evaluate(() => document.body.innerText.slice(0, 400));
    record('switch template', tmplBefore !== tmplAfter, tmplBefore !== tmplAfter ? 'preview changed' : 'no visible change');
    await shot(page, 'f04-template');

    // ── 3. The AI writer ───────────────────────────────────────────────────
    m = Date.now();
    const wroteOpened = await clickText(page, 'اكتب السيرة');
    await sleep(60_000); // structure + write, two sequential model calls
    const writeCall = since(m).find((c) => c.path === '/api/cv/write');
    record('AI write', wroteOpened && writeCall?.status === 200,
      wroteOpened ? (writeCall ? `${writeCall.status}` : 'no /api/cv/write call') : 'button not found');
    await shot(page, 'f05-write');
    await dismiss(page);

    // ── 4. PDF from the preview page ──────────────────────────────────────
    m = Date.now();
    await clickText(page, 'PDF');
    await sleep(35_000);
    const previewPdf = since(m).find((c) => c.path === '/api/cv/render');
    record('PDF (preview page)', previewPdf?.status === 200, previewPdf ? `${previewPdf.status}` : 'no call');
    await dismiss(page);

    // ── 5. The editor ──────────────────────────────────────────────────────
    m = Date.now();
    await clickText(page, 'افتح المحرر');
    await sleep(20_000);
    const inEditor = page.url().includes('/cv/edit');
    const loaded = since(m).find((c) => c.path === '/api/cv/document');
    record('open editor', inEditor && loaded?.status === 200,
      `${inEditor ? 'navigated' : 'did not navigate'}; load ${loaded?.status ?? 'none'}`);
    await shot(page, 'f06-editor');

    // Every AI tool and export, one at a time.
    const tools: Array<{ label: string; expect: string }> = [
      { label: 'PDF',            expect: '/api/cv-v2/render-pdf' },
      { label: 'Word',           expect: '/api/cv-v2/export-docx' },
      { label: 'رسالة تقديم',    expect: '/api/cv-v2/ai' },
      { label: 'تقييم السيرة',   expect: '/api/cv-v2/ai' },
      { label: 'فحص الكتابة',    expect: '/api/cv-v2/ai' },
      { label: 'مطابقة الوظيفة', expect: '/api/cv-v2/ai' },
      { label: 'اكتب عن نفسك',   expect: '/api/cv-v2/ai' },
      { label: 'تحسين شامل',     expect: '/api/cv-v2/enrich-stream' },
      { label: 'استيراد PDF',    expect: '/api/cv-v2/import' },
    ];

    for (const t of tools) {
      m = Date.now();
      const found = await clickText(page, t.label);
      await sleep(6_000);
      await dismiss(page);          // answer any dialog the click raised
      await sleep(22_000);          // let the work finish
      const calls = since(m).filter((c) => c.path.startsWith(t.expect));
      const good = calls.filter((c) => c.status < 400);
      const bad = calls.filter((c) => c.status >= 400);
      record(
        t.label,
        found && good.length > 0 && bad.length === 0,
        !found ? 'button not found'
          : bad.length ? bad.map((c) => `${c.status} ${c.path}`).join(', ')
          : good.length ? `${good[0].status} ${good[0].path}`
          : 'no matching API call',
      );
      await shot(page, `f07-${t.label.replace(/[\s/]+/g, '-')}`);
      await dismiss(page);
    }

    // ── 6. Editing persists ────────────────────────────────────────────────
    m = Date.now();
    await page.evaluate(() => {
      const inp = [...document.querySelectorAll('input[type="text"], textarea')]
        .find((e) => (e as HTMLInputElement).value?.length > 2) as HTMLInputElement | undefined;
      if (!inp) return;
      Object.getOwnPropertyDescriptor(
        inp.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value',
      )?.set?.call(inp, `${inp.value} ✎`);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(12_000);
    const saved = since(m).find((c) => c.path === '/api/cv/document');
    record('edit → autosave', saved !== undefined && saved.status < 400,
      saved ? `PATCH ${saved.status}` : 'no save call');
    await shot(page, 'f08-after-edit');
  } catch (e) {
    record('RUN', false, e instanceof Error ? e.message : String(e));
    await shot(page, 'f99-failure').catch(() => {});
  } finally {
    await sleep(5_000);
    const files = fs.existsSync(DL) ? fs.readdirSync(DL).filter((f) => !f.endsWith('.crdownload')) : [];

    console.log('\n══════════════ SUMMARY ══════════════');
    const pass = results.filter((r) => r.ok).length;
    console.log(`${pass}/${results.length} passed\n`);
    results.filter((r) => !r.ok).forEach((r) => console.log(`  ❌ ${r.step.padEnd(26)} ${r.note}`));

    console.log('\n══ DOWNLOADS ══');
    files.length
      ? files.forEach((f) => console.log(`  ✅ ${f} (${(fs.statSync(path.join(DL, f)).size / 1024).toFixed(0)} KB)`))
      : console.log('  (none)');

    console.log('\n══ API CALLS THAT FAILED ══');
    const bad = apiCalls.filter((c) => c.status >= 400);
    bad.length
      ? [...new Set(bad.map((c) => `${c.status} ${c.path}`))].forEach((s) => console.log(`  ✗ ${s}`))
      : console.log('  (none)');

    console.log('\n══ CONSOLE ERRORS ══');
    consoleErrors.length
      ? [...new Set(consoleErrors)].slice(0, 15).forEach((e) => console.log(`  ✗ ${e.slice(0, 160)}`))
      : console.log('  (none)');

    console.log(`\nscreenshots → ${OUT}`);
    await browser.close().catch(() => {});
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
